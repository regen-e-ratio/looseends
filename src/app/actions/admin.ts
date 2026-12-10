"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { eq, inArray } from "drizzle-orm";
import { db, schema } from "@/db";
import { audit, requireAdmin } from "@/lib/admin";
import { InvalidValue, columnsOf, display, parseValue, tableConf } from "@/lib/admin-data";
import { cancelSubscriptionNow, resyncSubscription } from "@/lib/billing";
import {
  activateSwitch,
  confirmAlive,
  dropClaim,
  processUser,
  resetAfterRelease,
  restartSchedule,
  revokeClaimLink,
  runSwitchCheck,
  sendClaimInvite,
  sendReminder,
} from "@/lib/switch";
import type { User } from "@/db/schema";
import { revokeGrant } from "@/lib/oauth";
import { accountEmails } from "@/lib/identities";

const { users, recipients } = schema;

export type AdminFormState = { error?: string; ok?: string };

const userUrl = (id: string, q: string) => `/admin/users/${id}?${q}`;
const back = (id: string, error: string): never => redirect(userUrl(id, `error=${encodeURIComponent(error)}`));

async function loadUser(id: string): Promise<User> {
  const u = await db.query.users.findFirst({ where: eq(users.id, id) });
  if (!u) redirect("/admin/users");
  return u;
}

/** One-click operations on a user, from the user page. */
export async function adminUserAction(formData: FormData) {
  const admin = await requireAdmin();
  const op = String(formData.get("op") ?? "");
  const u = await loadUser(String(formData.get("userId") ?? ""));
  const target = { id: u.id, email: u.email };
  let note = "";

  switch (op) {
    case "switch_on": {
      // Turns it on whether or not they pay (e.g. a complimentary account).
      if (u.switchEnabled) back(u.id, "The switch is already on.");
      if (!(await activateSwitch(u.id))) back(u.id, "The switch can't be turned on: this user has no trusted contacts.");
      break;
    }
    case "switch_off": {
      if (!u.switchEnabled) back(u.id, "The switch is already off.");
      // A pending claim is dropped without telling the contact the owner rejected it (the owner didn't).
      if (u.switchStatus === "warning" && u.claimRecipientId) await dropClaim(u.id);
      const [saved] = await db.update(users).set({ switchEnabled: false }).where(eq(users.id, u.id)).returning();
      await restartSchedule(saved);
      break;
    }
    case "check_in": {
      note = await confirmAlive(u.id);
      break;
    }
    case "reset_release": {
      if (u.switchStatus !== "triggered") back(u.id, "Nothing has been released.");
      await resetAfterRelease(u.id);
      break;
    }
    case "run_check": {
      note = await processUser({ id: u.id });
      break;
    }
    case "send_test_reminder": {
      try {
        await sendReminder(u, { test: true });
      } catch (err) {
        back(u.id, `Sending failed: ${err instanceof Error ? err.message : String(err)}`);
      }
      break;
    }
    case "resync_billing": {
      if (!u.billingSubscriptionId) back(u.id, "This user has no Paddle subscription.");
      try {
        await resyncSubscription(u.id, u.billingSubscriptionId!);
      } catch (err) {
        back(u.id, `Paddle: ${err instanceof Error ? err.message : String(err)}`);
      }
      break;
    }
    case "cancel_subscription": {
      if (!u.billingSubscriptionId || u.billingStatus === "canceled") back(u.id, "There is no subscription to cancel.");
      try {
        await cancelSubscriptionNow(u.billingSubscriptionId!);
        await resyncSubscription(u.id, u.billingSubscriptionId!);
      } catch (err) {
        back(u.id, `Paddle: ${err instanceof Error ? err.message : String(err)}`);
      }
      break;
    }
    case "unsuspend": {
      if (!u.suspendedAt) back(u.id, "This account isn't suspended.");
      const [saved] = await db.update(users).set({ suspendedAt: null, suspendedReason: null }).where(eq(users.id, u.id)).returning();
      // Paused time doesn't count against them: the check-in schedule starts again from today.
      await restartSchedule(saved);
      break;
    }
    case "sign_out_all": {
      const ended = await db.delete(schema.sessions).where(eq(schema.sessions.userId, u.id)).returning({ t: schema.sessions.tokenHash });
      note = `${ended.length} session${ended.length === 1 ? "" : "s"}`;
      break;
    }
    default:
      back(u.id, "Unknown action.");
  }
  await audit(admin, `user.${op}`, target, note ? { result: note } : undefined);
  revalidatePath("/admin", "layout");
  redirect(userUrl(u.id, `done=${op}${note ? `&result=${encodeURIComponent(note)}` : ""}`));
}

/** Operations on one trusted contact, from the user page. */
export async function adminContactAction(formData: FormData) {
  const admin = await requireAdmin();
  const op = String(formData.get("op") ?? "");
  const r = await db.query.recipients.findFirst({ where: eq(recipients.id, String(formData.get("id") ?? "")) });
  if (!r) redirect("/admin/users");
  const owner = await loadUser(r.userId);
  const target = { id: owner.id, email: owner.email };

  if (op === "delete") {
    await db.delete(recipients).where(eq(recipients.id, r.id));
    if (owner.claimRecipientId === r.id) await dropClaim(owner.id);
  } else if (op === "resend_claim") {
    if (!(owner.switchEnabled && owner.switchMode === "claim")) back(owner.id, "Claim links are only used when the switch is on in claim mode.");
    try {
      await sendClaimInvite(owner, r);
    } catch (err) {
      back(owner.id, `Sending failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  } else if (op === "revoke_claim") {
    await revokeClaimLink(r.id);
  } else {
    back(owner.id, "Unknown action.");
  }
  await audit(admin, `contact.${op}`, target, { contactId: r.id, contactEmail: r.email });
  revalidatePath("/admin", "layout");
  redirect(userUrl(owner.id, `done=contact_${op}`));
}

/**
 * Suspends an abusive account: it is signed out everywhere, can't sign in or make the app send anything, and its
 * release switch is paused (nothing is released while suspended). The subscription is left alone.
 */
export async function adminSuspendAction(_prev: AdminFormState, formData: FormData): Promise<AdminFormState> {
  const admin = await requireAdmin();
  const u = await loadUser(String(formData.get("userId") ?? ""));
  const reason = String(formData.get("reason") ?? "").trim().slice(0, 500);
  if (!reason) return { error: "Write why, for the audit log and for whoever looks at this later." };
  if (u.id === admin.id) return { error: "You can't suspend your own account." };
  if (u.suspendedAt) return { error: "This account is already suspended." };
  await db.update(users).set({ suspendedAt: new Date(), suspendedReason: reason }).where(eq(users.id, u.id));
  const ended = await db.delete(schema.sessions).where(eq(schema.sessions.userId, u.id)).returning({ t: schema.sessions.tokenHash });
  await audit(admin, "user.suspend", { id: u.id, email: u.email }, { reason, sessionsEnded: ended.length });
  revalidatePath("/admin", "layout");
  redirect(userUrl(u.id, "done=suspend"));
}

/** Deletes an account the way the user would: the Paddle subscription is cancelled first. */
export async function adminDeleteUserAction(_prev: AdminFormState, formData: FormData): Promise<AdminFormState> {
  const admin = await requireAdmin();
  const u = await loadUser(String(formData.get("userId") ?? ""));
  if (String(formData.get("confirm") ?? "").trim().toLowerCase() !== u.email) return { error: "Type the user's email address to confirm." };
  if (u.id === admin.id) return { error: "You can't delete your own account from the back office." };
  if (u.billingSubscriptionId && u.billingStatus !== "canceled") {
    try {
      await cancelSubscriptionNow(u.billingSubscriptionId);
    } catch (err) {
      return { error: `Paddle couldn't cancel the subscription, so nothing was deleted: ${err instanceof Error ? err.message : String(err)}` };
    }
  }
  const addresses = await accountEmails(u);
  await db.delete(users).where(eq(users.id, u.id));
  await db.delete(schema.loginTokens).where(inArray(schema.loginTokens.email, addresses));
  await audit(admin, "user.delete", { id: u.id, email: u.email }, { billingSubscriptionId: u.billingSubscriptionId });
  revalidatePath("/admin", "layout");
  redirect("/admin/users?deleted=1");
}

/** Saves the changed fields of one database row (data browser). */
export async function adminSaveRowAction(_prev: AdminFormState, formData: FormData): Promise<AdminFormState> {
  const admin = await requireAdmin();
  const conf = tableConf(String(formData.get("table") ?? ""));
  if (!conf || !conf.pk || conf.editable.length === 0) return { error: "This table can't be edited." };
  const cols = Object.fromEntries(columnsOf(conf));
  const pkCol = cols[conf.pk];
  const id = String(formData.get("id") ?? "");
  const [before] = (await db.select().from(conf.table).where(eq(pkCol, id)).limit(1)) as Record<string, unknown>[];
  if (!before) return { error: "This row no longer exists." };

  const changes: Record<string, unknown> = {};
  try {
    for (const key of conf.editable) {
      if (!formData.has(`present_${key}`)) continue;
      const value = parseValue(conf, key, cols[key], formData.get(`f_${key}`) as string | null, formData.get(`null_${key}`) === "on");
      const old = before[key];
      const same =
        value instanceof Date && old instanceof Date ? value.getTime() === old.getTime() : JSON.stringify(value) === JSON.stringify(old);
      if (!same) changes[key] = value;
    }
  } catch (err) {
    if (err instanceof InvalidValue) return { error: err.message };
    throw err;
  }
  if (Object.keys(changes).length === 0) return { ok: "Nothing changed." };

  if (conf.table === users && typeof changes.email === "string") {
    const taken = await db.query.users.findFirst({ columns: { id: true }, where: eq(users.email, changes.email) });
    if (taken) return { error: "Another account already uses this email." };
  }
  try {
    await db.update(conf.table).set(changes).where(eq(pkCol, id));
  } catch (err) {
    return { error: `The database refused the change: ${err instanceof Error ? err.message : String(err)}` };
  }
  // A contact's personal claim link belongs to their old address: it stops working, like when the owner edits it.
  if (conf.table === recipients && "email" in changes) await revokeClaimLink(id);

  const owner = await ownerOf(conf.table, before);
  await audit(admin, `data.update.${String(formData.get("table"))}`, owner, {
    id,
    changes: Object.fromEntries(Object.keys(changes).map((k) => [k, { from: display(conf, k, before[k]), to: display(conf, k, changes[k]) }])),
  });
  revalidatePath("/admin", "layout");
  return { ok: `Saved ${Object.keys(changes).join(", ")}.` };
}

/** Deletes one database row (data browser). Users are deleted from their own page. */
export async function adminDeleteRowAction(formData: FormData) {
  const admin = await requireAdmin();
  const name = String(formData.get("table") ?? "");
  const conf = tableConf(name);
  if (!conf || !conf.pk || !conf.deletable) redirect("/admin/data");
  const pkCol = Object.fromEntries(columnsOf(conf))[conf.pk];
  const id = String(formData.get("id") ?? "");
  const [row] = (await db.delete(conf.table).where(eq(pkCol, id)).returning()) as Record<string, unknown>[];
  if (row) {
    if (conf.table === recipients) {
      const owner = await db.query.users.findFirst({ where: eq(users.id, String(row.userId)) });
      if (owner?.claimRecipientId === id) await dropClaim(owner.id);
    }
    await audit(admin, `data.delete.${name}`, await ownerOf(conf.table, row), { id: display(conf, conf.pk, id) });
  }
  revalidatePath("/admin", "layout");
  redirect(`/admin/data/${name}?deleted=1`);
}

/** The user a row belongs to, for the audit log. */
async function ownerOf(table: unknown, row: Record<string, unknown>): Promise<{ id: string; email: string } | null> {
  if (table === users) return { id: String(row.id), email: String(row.email) };
  const userId = typeof row.userId === "string" ? row.userId : null;
  if (!userId) return null;
  const u = await db.query.users.findFirst({ columns: { id: true, email: true }, where: eq(users.id, userId) });
  return u ?? { id: userId, email: "(deleted)" };
}

/** Runs the daily release-switch job now. */
export async function adminRunCronAction() {
  const admin = await requireAdmin();
  const summary = await runSwitchCheck();
  await audit(admin, "system.run_check", null, summary as Record<string, unknown>);
  redirect(`/admin/system?ran=${encodeURIComponent(JSON.stringify(summary))}`);
}

/** Resets every rate-limit counter (lets a blocked user sign in or send emails again at once). */
export async function adminClearRateLimitsAction() {
  const admin = await requireAdmin();
  const rows = await db.delete(schema.rateLimits).returning();
  await audit(admin, "system.clear_rate_limits", null, { cleared: rows.length });
  redirect(`/admin/system?cleared=${rows.length}`);
}

/** Disconnects an AI app: its tokens stop working at once. */
export async function adminRevokeGrantAction(formData: FormData) {
  const admin = await requireAdmin();
  const id = String(formData.get("grantId") ?? "");
  const grant = await db.query.oauthGrants.findFirst({ where: eq(schema.oauthGrants.id, id) });
  if (grant && !grant.revokedAt) {
    await revokeGrant(grant.id, `disconnected by ${admin.email}`);
    await audit(admin, "mcp.disconnect", null, { grantId: grant.id, clientId: grant.clientId });
  }
  revalidatePath("/admin/ai");
  redirect("/admin/ai?disconnected=1");
}

/** Resolves, mutes or reopens an error group. A resolved error reopens by itself (and alerts) if it happens again. */
export async function adminErrorStatusAction(formData: FormData) {
  const admin = await requireAdmin();
  const fingerprint = String(formData.get("fingerprint") ?? "");
  const status = String(formData.get("status") ?? "");
  if (!/^[0-9a-f]{16}$/.test(fingerprint) || !["open", "resolved", "muted"].includes(status)) throw new Error("bad request");
  const [g] = await db
    .update(schema.errorGroups)
    .set({
      status: status as "open" | "resolved" | "muted",
      statusChangedAt: new Date(),
      statusChangedBy: admin.email,
      // Reopening by hand counts as already known: no alert for it.
      ...(status === "open" ? { notifiedAt: new Date() } : {}),
    })
    .where(eq(schema.errorGroups.fingerprint, fingerprint))
    .returning();
  if (g) await audit(admin, `errors.${status === "open" ? "reopen" : status === "resolved" ? "resolve" : "mute"}`, null, { fingerprint, name: g.name });
  revalidatePath("/admin/errors");
  redirect(`/admin/errors/${fingerprint}?status=${status}`);
}
