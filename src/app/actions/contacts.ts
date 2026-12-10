"use server";

import { redirect } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "@/db";
import { normalizeEmail, requireUser } from "@/lib/auth";
import { accountEmails } from "@/lib/identities";
import { encryptNullable } from "@/lib/crypto";
import { contactAddedEmail, sendEmail } from "@/lib/email";
import { dropClaim, revokeClaimLink, sendClaimInvite } from "@/lib/switch";
import { RateLimited, TOO_MANY_WRITES, writeAllowed } from "@/lib/rate-limit";
import { MAX_CONTACTS } from "@/lib/config";
import { oneLineName } from "@/lib/validation";
import type { FormState } from "./vault";

const { recipients } = schema;

const contactSchema = z.object({
  name: oneLineName("Please enter a name"),
  email: z.preprocess((v) => normalizeEmail(String(v ?? "")), z.email("Please enter a valid email")),
  personalMessage: z.string().trim().max(20_000).optional().default(""),
});

export async function saveContactAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const user = await requireUser();
  if (!(await writeAllowed(user.id))) return { error: TOO_MANY_WRITES };
  const id = String(formData.get("id") ?? "") || null;
  const parsed = contactSchema.safeParse({
    name: formData.get("name"),
    email: formData.get("email"),
    personalMessage: formData.get("personalMessage") ?? "",
  });
  if (!parsed.success) return { fieldErrors: z.flattenError(parsed.error).fieldErrors };
  const { name, email, personalMessage } = parsed.data;
  if ((await accountEmails(user)).includes(email)) return { fieldErrors: { email: ["This is your own email — add someone you trust instead."] } };

  const values = { name, email, personalMessage: encryptNullable(personalMessage) };

  const claimMode = user.switchEnabled && user.switchMode === "claim";

  if (id) {
    const before = await db.query.recipients.findFirst({ where: and(eq(recipients.id, id), eq(recipients.userId, user.id)) });
    if (!before) return { error: "Contact not found." };
    const emailChanged = before.email !== email;
    if (emailChanged) {
      const taken = await db.query.recipients.findFirst({ where: and(eq(recipients.userId, user.id), eq(recipients.email, email)) });
      if (taken) return { fieldErrors: { email: ["You already added this person."] } };
    }
    const [updated] = await db.update(recipients).set(values).where(eq(recipients.id, id)).returning();
    let failed = false;
    if (emailChanged) {
      // The old personal link belongs to the old address: it must stop working whatever the mode.
      await revokeClaimLink(id);
      if (claimMode) {
        await sendClaimInvite(user, updated).catch((e) => {
          console.error("claim invite failed", e);
          failed = true;
        });
      }
    }
    redirect(`/contacts?saved=1${failed ? "&notifyFailed=1" : ""}`);
  }

  const existing = await db.select({ email: recipients.email }).from(recipients).where(eq(recipients.userId, user.id));
  if (existing.length >= MAX_CONTACTS) return { error: `You can add up to ${MAX_CONTACTS} contacts.` };
  if (existing.some((r) => r.email === email)) return { fieldErrors: { email: ["You already added this person."] } };

  const [row] = await db.insert(recipients).values({ ...values, userId: user.id }).returning();

  let notifyFailed = false;
  let limited = false;
  if (claimMode) {
    // In claim mode every contact must have their personal "request access" link.
    try {
      await sendClaimInvite(user, row);
    } catch (err) {
      if (err instanceof RateLimited) limited = true;
      else console.error("claim invite failed", err);
      notifyFailed = true;
    }
  } else if (formData.get("notify") === "on") {
    try {
      await sendEmail(contactAddedEmail({ to: email, recipientName: name, ownerName: user.name || user.email, ownerEmail: user.email }), { by: user });
      await db.update(recipients).set({ notifiedAt: new Date() }).where(eq(recipients.id, row.id));
    } catch (err) {
      if (err instanceof RateLimited) limited = true;
      else console.error("contact notification failed", err);
      notifyFailed = true;
    }
  }
  redirect(`/contacts?saved=1${limited ? "&limited=1" : notifyFailed ? "&notifyFailed=1" : ""}`);
}

export async function deleteContactAction(formData: FormData) {
  const user = await requireUser();
  if (!(await writeAllowed(user.id))) redirect("/contacts?busy=1");
  const id = String(formData.get("id") ?? "");
  const deleted = await db.delete(recipients).where(and(eq(recipients.id, id), eq(recipients.userId, user.id))).returning({ id: recipients.id });
  // Removing the person who made a pending claim cancels that claim.
  if (deleted.length && user.claimRecipientId === id) await dropClaim(user.id);
  redirect("/contacts");
}

export async function resendClaimLinkAction(formData: FormData) {
  const user = await requireUser();
  const id = String(formData.get("id") ?? "");
  if (!(user.switchEnabled && user.switchMode === "claim")) redirect("/contacts");
  const r = await db.query.recipients.findFirst({ where: and(eq(recipients.id, id), eq(recipients.userId, user.id)) });
  if (!r) redirect("/contacts");
  try {
    await sendClaimInvite(user, r);
  } catch (err) {
    if (err instanceof RateLimited) redirect("/contacts?limited=1");
    console.error("claim invite failed", err);
    redirect("/contacts?notifyFailed=1");
  }
  redirect("/contacts?resent=1");
}
