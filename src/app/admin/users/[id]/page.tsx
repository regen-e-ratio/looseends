import Link from "next/link";
import { notFound } from "next/navigation";
import { and, desc, eq, gt, inArray, or, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import { fmt, requireAdmin } from "@/lib/admin";
import { ITEM_KINDS } from "@/lib/items";
import { accessLevel } from "@/lib/billing-rules";
import { nextCheckInDue, releaseDate } from "@/lib/switch-rules";
import { adminContactAction, adminUserAction } from "@/app/actions/admin";
import { Alert, Badge, Card } from "@/components/ui";
import { DataTable, Dl, Td } from "@/components/admin/table";
import { BillingBadge, EmailStatusBadge, SwitchBadge } from "@/components/admin/badges";
import { OpButton } from "@/components/admin/op-button";
import { EventTable } from "@/components/admin/events";
import { userEvents } from "@/lib/log-queries";
import { DeleteUserForm } from "@/components/admin/delete-user-form";
import { SuspendUserForm } from "@/components/admin/suspend-user-form";
import { DAY_SECONDS, KEYS, PERSONAL, userEmailLimit } from "@/lib/budget-rules";
import { peek } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

const { users, recipients, items, itemRecipients, sessions, emailLog, billingEvents, adminAudit } = schema;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const DONE: Record<string, string> = {
  switch_on: "The release switch is on.",
  switch_off: "The release switch is off.",
  check_in: "Check-in recorded.",
  reset_release: "Access links revoked and the timer restarted.",
  run_check: "Switch check ran for this user.",
  send_test_reminder: "Test reminder sent to the user.",
  resync_billing: "Subscription re-read from Paddle.",
  cancel_subscription: "Subscription cancelled in Paddle.",
  sign_out_all: "Signed out everywhere.",
  suspend: "Account suspended: signed out everywhere, and its release switch is paused.",
  unsuspend: "Suspension lifted. The check-in schedule starts again from today.",
  contact_delete: "Contact deleted.",
  contact_resend_claim: "Claim link sent to the contact.",
  contact_revoke_claim: "The contact's claim link no longer works.",
};

function paddleUrl(kind: "customers" | "subscriptions", id: string) {
  const sandbox = (process.env.PADDLE_CLIENT_TOKEN ?? "").startsWith("test_");
  return `https://${sandbox ? "sandbox-" : ""}vendors.paddle.com/${kind}-v2/${encodeURIComponent(id)}`;
}

function Section({ title, children, actions }: { title: string; children: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <Card>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">{title}</h2>
        {actions}
      </div>
      {children}
    </Card>
  );
}

export default async function AdminUser({ params, searchParams }: PageProps<"/admin/users/[id]">) {
  await requireAdmin();
  const { id } = await params;
  const sp = await searchParams;
  if (!UUID.test(id)) notFound();
  const u = await db.query.users.findFirst({ where: eq(users.id, id) });
  if (!u) notFound();

  const contacts = await db.select().from(recipients).where(eq(recipients.userId, u.id)).orderBy(recipients.createdAt);
  const vault = await db
    .select({ id: items.id, kind: items.kind, shareWithAll: items.shareWithAll, createdAt: items.createdAt, updatedAt: items.updatedAt })
    .from(items)
    .where(eq(items.userId, u.id))
    .orderBy(desc(items.updatedAt));
  const shares = vault.length
    ? await db.select().from(itemRecipients).where(inArray(itemRecipients.itemId, vault.map((v) => v.id)))
    : [];
  const [sess] = await db
    .select({ n: sql<number>`count(*)::int`, last: sql<Date | null>`max(${sessions.createdAt})` })
    .from(sessions)
    .where(and(eq(sessions.userId, u.id), gt(sessions.expiresAt, new Date())));
  const methods = await db.select().from(schema.userIdentities).where(eq(schema.userIdentities.userId, u.id)).orderBy(schema.userIdentities.createdAt);
  const addresses = [...new Set([u.email, ...methods.filter((m) => m.kind === "email").map((m) => m.value), ...contacts.map((c) => c.email)])];
  const mails = await db
    .select({ id: emailLog.id, to: emailLog.to, kind: emailLog.kind, subject: emailLog.subject, status: emailLog.status, createdAt: emailLog.createdAt })
    .from(emailLog)
    .where(inArray(emailLog.to, addresses))
    .orderBy(desc(emailLog.createdAt))
    .limit(30);
  const events = await db
    .select({ id: billingEvents.id, eventType: billingEvents.eventType, outcome: billingEvents.outcome, receivedAt: billingEvents.receivedAt })
    .from(billingEvents)
    .where(
      or(
        eq(billingEvents.userId, u.id),
        u.billingCustomerId ? eq(billingEvents.customerId, u.billingCustomerId) : sql`false`,
        u.billingSubscriptionId ? eq(billingEvents.subscriptionId, u.billingSubscriptionId) : sql`false`,
      ),
    )
    .orderBy(desc(billingEvents.receivedAt))
    .limit(20);
  const changes = await db.select().from(adminAudit).where(eq(adminAudit.targetUserId, u.id)).orderBy(desc(adminAudit.at)).limit(20);

  const claimant = contacts.find((c) => c.id === u.claimRecipientId);
  const op = (name: string) => ({ op: name, userId: u.id });
  const done = typeof sp.done === "string" ? DONE[sp.done] : undefined;
  const result = typeof sp.result === "string" ? sp.result : undefined;
  const error = typeof sp.error === "string" ? sp.error : undefined;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <Link href="/admin/users" className="text-sm text-stone-500 hover:underline">
            ← Users
          </Link>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight">{u.email}</h1>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-stone-600">
            {u.name && <span>{u.name}</span>}
            {u.suspendedAt && <Badge tone="red">Suspended</Badge>}
            <SwitchBadge user={u} />
            <BillingBadge status={u.billingStatus} />
          </div>
        </div>
        <Link href={`/admin/data/users/${u.id}`} className="text-sm font-medium text-teal-700 hover:underline">
          Edit every field →
        </Link>
      </div>

      {done && (
        <Alert tone="success">
          {done}
          {result && <> Result: <strong>{result}</strong></>}
        </Alert>
      )}
      {error && <Alert tone="danger">{error}</Alert>}
      {u.suspendedAt && (
        <Alert tone="danger">
          <strong>Suspended</strong> since {fmt(u.suspendedAt)}: {u.suspendedReason}. They can&apos;t sign in or send anything, and their release switch is
          paused (no reminders, nothing released).
        </Alert>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <Section title="Account">
          <Dl
            rows={[
              ["Id", <span key="id" className="font-mono text-xs">{u.id}</span>],
              ["Signed up", fmt(u.createdAt)],
              ["Source", u.signupSource ?? "direct / homepage"],
              ["Campaign", u.signupCampaign ?? "—"],
              ["Setup finished", fmt(u.onboardedAt)],
              [
                "Sign-in methods",
                <ul key="m" className="space-y-0.5">
                  {methods.map((m) => (
                    <li key={m.id}>
                      {m.kind === "email" ? "✉️" : "💬"} {m.value}
                      {m.kind === "email" && m.value === u.email && <span className="text-xs text-teal-700"> · primary</span>}
                      <span className="text-xs font-normal text-stone-500"> · last used {fmt(m.lastUsedAt)}</span>
                    </li>
                  ))}
                </ul>,
              ],
              ["Signed-in browsers", `${sess.n}${sess.last ? ` · latest ${fmt(new Date(sess.last))}` : ""}`],
              ["Emails they triggered today", `${await peek(KEYS.userEmails(u.id), DAY_SECONDS)} of ${userEmailLimit(accessLevel(u))}`],
              ["Changes in the last hour", `${await peek(KEYS.writes(u.id), 3600)} of ${PERSONAL.writesPerHour}`],
              ["Vault items", String(vault.length)],
            ]}
          />
          <div className="mt-4 flex flex-wrap gap-2">
            <OpButton action={adminUserAction} fields={op("sign_out_all")} confirm="Sign this user out on every device?">
              Sign out everywhere
            </OpButton>
          </div>
        </Section>

        <Section title="Subscription">
          <Dl
            rows={[
              ["Status", <BillingBadge key="s" status={u.billingStatus} />],
              ["Access", accessLevel(u)],
              [
                "Paddle customer",
                u.billingCustomerId ? (
                  <a key="c" href={paddleUrl("customers", u.billingCustomerId)} target="_blank" rel="noreferrer" className="font-mono text-xs text-teal-700 hover:underline">
                    {u.billingCustomerId} ↗
                  </a>
                ) : (
                  "—"
                ),
              ],
              [
                "Subscription",
                u.billingSubscriptionId ? (
                  <a key="sub" href={paddleUrl("subscriptions", u.billingSubscriptionId)} target="_blank" rel="noreferrer" className="font-mono text-xs text-teal-700 hover:underline">
                    {u.billingSubscriptionId} ↗
                  </a>
                ) : (
                  "—"
                ),
              ],
              ["Paid until", fmt(u.billingPeriodEndsAt)],
              ["Ends on (cancelled)", fmt(u.billingCancelsAt)],
              ["Last update from Paddle", fmt(u.billingUpdatedAt)],
            ]}
          />
          <div className="mt-4 flex flex-wrap gap-2">
            {u.billingSubscriptionId && (
              <OpButton action={adminUserAction} fields={op("resync_billing")}>
                Re-read from Paddle
              </OpButton>
            )}
            {u.billingSubscriptionId && u.billingStatus !== "canceled" && (
              <OpButton
                action={adminUserAction}
                fields={op("cancel_subscription")}
                variant="danger"
                confirm="Cancel this subscription in Paddle immediately? Refunds are made in Paddle's dashboard."
              >
                Cancel subscription now
              </OpButton>
            )}
          </div>
          <p className="mt-3 text-xs text-stone-500">Refunds, invoices and payment methods are managed in Paddle&apos;s dashboard (links above).</p>
        </Section>
      </div>

      <Section title="Release switch">
        <div className="grid gap-6 lg:grid-cols-2">
          <Dl
            rows={[
              ["State", <SwitchBadge key="s" user={u} />],
              ["Mode", u.switchMode === "claim" ? "Trusted contacts claim" : "Email check-ins"],
              ["Check-in every", `${u.checkInIntervalDays} days`],
              [u.switchMode === "claim" ? "Time to reject a claim" : "Grace period", `${u.gracePeriodDays} days`],
              ["Last check-in", fmt(u.lastCheckInAt)],
            ]}
          />
          <Dl
            rows={[
              ["Next check-in due", u.switchEnabled && u.switchMode === "checkin" && u.switchStatus === "active" ? fmt(nextCheckInDue(u)) : "—"],
              ["Release if no answer", u.switchEnabled && u.switchStatus !== "triggered" && (u.switchMode === "checkin" || u.switchStatus === "warning") ? fmt(releaseDate(u)) : "—"],
              ["Warning since", fmt(u.warningStartedAt)],
              ["Last reminder", fmt(u.lastReminderAt)],
              ["Claim made by", claimant ? `${claimant.name} <${claimant.email}>` : "—"],
              ["Released", fmt(u.triggeredAt)],
            ]}
          />
        </div>
        <div className="mt-5 flex flex-wrap gap-2">
          {!u.switchEnabled && (
            <OpButton action={adminUserAction} fields={op("switch_on")} confirm="Turn the switch on with the user's saved settings, without a subscription?">
              Turn on (free)
            </OpButton>
          )}
          {u.switchEnabled && (
            <OpButton action={adminUserAction} fields={op("switch_off")} confirm="Turn this user's release switch off? A pending claim is dropped.">
              Turn off
            </OpButton>
          )}
          {u.switchStatus !== "triggered" && (
            <OpButton
              action={adminUserAction}
              fields={op("check_in")}
              confirm={claimant ? `This rejects ${claimant.name}'s pending claim and emails them. Continue?` : "Record a check-in for this user now?"}
            >
              {claimant ? "Check in (rejects the claim)" : "Record a check-in"}
            </OpButton>
          )}
          {u.switchStatus === "triggered" && (
            <OpButton action={adminUserAction} fields={op("reset_release")} variant="danger" confirm="Revoke every access link and restart the timer?">
              Revoke access &amp; reset
            </OpButton>
          )}
          <OpButton action={adminUserAction} fields={op("run_check")} confirm="Run the daily check for this user now? It may send a reminder or release the vault if it is due.">
            Run the daily check now
          </OpButton>
          <OpButton action={adminUserAction} fields={op("send_test_reminder")} confirm={`Send a [Test] check-in reminder to ${u.email}?`}>
            Send test reminder
          </OpButton>
        </div>
      </Section>

      <Section title={`Trusted contacts (${contacts.length})`}>
        <DataTable head={["Name", "Email", "Added", "Told", "Claim link", "Release", ""]} empty={contacts.length === 0}>
          {contacts.map((c) => (
            <tr key={c.id}>
              <Td>{c.name}</Td>
              <Td>{c.email}</Td>
              <Td className="whitespace-nowrap">{fmt(c.createdAt)}</Td>
              <Td className="whitespace-nowrap">{fmt(c.notifiedAt)}</Td>
              <Td className="whitespace-nowrap">{c.claimTokenHash ? `sent ${fmt(c.claimLinkSentAt)}` : "none"}</Td>
              <Td className="whitespace-nowrap">{c.releasedAt ? `sent ${fmt(c.releasedAt)}` : c.accessTokenHash ? "link created" : "—"}</Td>
              <Td>
                <div className="flex flex-wrap justify-end gap-1.5">
                  <Link href={`/admin/data/recipients/${c.id}`} className="rounded-lg border border-stone-300 px-3 py-1.5 text-xs font-medium hover:bg-stone-50">
                    Edit
                  </Link>
                  {u.switchEnabled && u.switchMode === "claim" && (
                    <OpButton action={adminContactAction} fields={{ op: "resend_claim", id: c.id }} confirm={`Email ${c.email} a new claim link?`}>
                      Send claim link
                    </OpButton>
                  )}
                  {c.claimTokenHash && (
                    <OpButton action={adminContactAction} fields={{ op: "revoke_claim", id: c.id }} confirm="Make this contact's claim link stop working?">
                      Revoke link
                    </OpButton>
                  )}
                  <OpButton action={adminContactAction} fields={{ op: "delete", id: c.id }} variant="danger" confirm={`Delete ${c.name} from this user's contacts?`}>
                    Delete
                  </OpButton>
                </div>
              </Td>
            </tr>
          ))}
        </DataTable>
      </Section>

      <Section title={`Vault (${vault.length} item${vault.length === 1 ? "" : "s"})`}>
        <p className="mb-3 text-sm text-stone-600">Contents are encrypted and are deliberately not shown in the back office.</p>
        <DataTable head={["Kind", "Shared with", "Created", "Updated", ""]} empty={vault.length === 0}>
          {vault.map((it) => {
            const names = shares.filter((s) => s.itemId === it.id).map((s) => contacts.find((c) => c.id === s.recipientId)?.name ?? "?");
            return (
              <tr key={it.id}>
                <Td>{ITEM_KINDS[it.kind as keyof typeof ITEM_KINDS]?.label ?? it.kind}</Td>
                <Td>{it.shareWithAll ? "everyone" : names.length ? names.join(", ") : "nobody"}</Td>
                <Td className="whitespace-nowrap">{fmt(it.createdAt)}</Td>
                <Td className="whitespace-nowrap">{fmt(it.updatedAt)}</Td>
                <Td>
                  <Link href={`/admin/data/items/${it.id}`} className="text-xs text-teal-700 hover:underline">
                    Row
                  </Link>
                </Td>
              </tr>
            );
          })}
        </DataTable>
      </Section>

      <Section
        title="Emails to this user and their contacts"
        actions={
          <Link href={`/admin/emails?q=${encodeURIComponent(u.email)}`} className="text-sm text-teal-700 hover:underline">
            All emails to {u.email} →
          </Link>
        }
      >
        <DataTable head={["When", "To", "Kind", "Subject", "Status"]} empty={mails.length === 0}>
          {mails.map((m) => (
            <tr key={m.id}>
              <Td className="whitespace-nowrap">{fmt(m.createdAt)}</Td>
              <Td>{m.to === u.email ? "user" : m.to}</Td>
              <Td>{m.kind}</Td>
              <Td>
                <Link href={`/admin/emails/${m.id}`} className="text-teal-700 hover:underline">
                  {m.subject}
                </Link>
              </Td>
              <Td>
                <EmailStatusBadge status={m.status} />
              </Td>
            </tr>
          ))}
        </DataTable>
      </Section>

      <div className="grid gap-6 lg:grid-cols-2">
        <Section title="Paddle events">
          <DataTable head={["Received", "Event", "Outcome"]} empty={events.length === 0}>
            {events.map((e) => (
              <tr key={e.id}>
                <Td className="whitespace-nowrap">{fmt(e.receivedAt)}</Td>
                <Td>
                  <Link href={`/admin/payments/${encodeURIComponent(e.id)}`} className="text-teal-700 hover:underline">
                    {e.eventType}
                  </Link>
                </Td>
                <Td>{e.outcome}</Td>
              </tr>
            ))}
          </DataTable>
        </Section>
        <Section title="Back-office changes">
          <DataTable head={["When", "By", "Action"]} empty={changes.length === 0}>
            {changes.map((a) => (
              <tr key={a.id}>
                <Td className="whitespace-nowrap">{fmt(a.at)}</Td>
                <Td>{a.adminEmail}</Td>
                <Td>
                  {a.action}
                  {a.details != null && <pre className="mt-1 whitespace-pre-wrap break-all text-xs text-stone-500">{JSON.stringify(a.details)}</pre>}
                </Td>
              </tr>
            ))}
          </DataTable>
        </Section>
      </div>

      <Section
        title="Recent events"
        actions={
          <Link href={`/admin/logs?user=${u.id}&hours=2160`} className="text-sm text-teal-700 hover:underline">
            All events for this user →
          </Link>
        }
      >
        <EventTable rows={await userEvents(u.id, 15)} showUser={false} />
      </Section>

      <Section title={u.suspendedAt ? "Suspension" : "Suspend account"}>
        {u.suspendedAt ? (
          <OpButton action={adminUserAction} fields={op("unsuspend")} confirm="Lift the suspension? Their check-in schedule restarts from today.">
            Lift the suspension
          </OpButton>
        ) : (
          <>
            <p className="mb-4 text-sm text-stone-600">
              For abuse. Signs them out everywhere; they can&apos;t sign in or make us send anything, and their release switch is paused (no reminders,
              nothing released) until you lift it. Their subscription isn&apos;t touched: cancel it above if needed.
            </p>
            <SuspendUserForm userId={u.id} />
          </>
        )}
      </Section>

      <Section title="Delete account">
        <p className="mb-4 text-sm text-stone-600">
          Cancels the Paddle subscription first (nothing is deleted if Paddle can&apos;t be reached), then deletes the account, vault and contacts.
          This can&apos;t be undone.
        </p>
        <DeleteUserForm userId={u.id} email={u.email} />
      </Section>
    </div>
  );
}
