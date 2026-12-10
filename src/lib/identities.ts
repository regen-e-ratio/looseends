import "server-only";
import { randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { and, asc, desc, eq, gt, isNull, lt, ne, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import type { User, UserIdentity } from "@/db/schema";
import { hashToken, newToken } from "./crypto";
import { appUrl } from "./config";
import { emailVerificationEmail, securityNoticeEmail, sendEmail } from "./email";
import { allow, clientKey } from "./rate-limit";
import { phoneCodesLeft, spendPhoneCode } from "./budget";
import { DAY_SECONDS, KEYS, PERSONAL } from "./budget-rules";
import { sendPhoneCode } from "./messaging";
import { log } from "./log";
import { CODE_ATTEMPTS, CODE_DIGITS, CODE_MINUTES, EMAIL_VERIFICATION_HOURS, MAX_EMAILS, MAX_PHONES, maskPhone } from "./identity-rules";

/**
 * Sign-in methods. An account is its user id; it can be reached through several verified email addresses and
 * phone numbers (user_identities). users.email is the primary address: receipts and renewal reminders go there,
 * and it is always one of the account's identities. Check-in reminders go to every verified address.
 */

const { users, userIdentities, emailVerifications, phoneCodes } = schema;

export type Kind = "email" | "phone";

/** The account's sign-in methods: emails (primary first), then phones, oldest first. */
export async function listIdentities(user: Pick<User, "id" | "email">): Promise<UserIdentity[]> {
  const rows = await db.select().from(userIdentities).where(eq(userIdentities.userId, user.id)).orderBy(asc(userIdentities.createdAt));
  const rank = (i: UserIdentity) => (i.kind === "email" ? (i.value === user.email ? 0 : 1) : 2);
  return rows.sort((a, b) => rank(a) - rank(b));
}

/** Every verified email address of the account, the primary first. */
export async function accountEmails(user: Pick<User, "id" | "email">): Promise<string[]> {
  const rows = await db
    .select({ value: userIdentities.value })
    .from(userIdentities)
    .where(and(eq(userIdentities.userId, user.id), eq(userIdentities.kind, "email")))
    .orderBy(asc(userIdentities.createdAt));
  return [...new Set([user.email, ...rows.map((r) => r.value)])];
}

async function ensureIdentity(userId: string, kind: Kind, value: string) {
  await db.insert(userIdentities).values({ userId, kind, value }).onConflictDoNothing();
}

async function markUsed(kind: Kind, value: string) {
  await db
    .update(userIdentities)
    .set({ lastUsedAt: new Date() })
    .where(and(eq(userIdentities.kind, kind), eq(userIdentities.value, value)));
}

/** The account an email address signs in to, if any. */
export async function findUserByEmail(email: string): Promise<User | null> {
  const [row] = await db
    .select({ user: users })
    .from(userIdentities)
    .innerJoin(users, eq(users.id, userIdentities.userId))
    .where(and(eq(userIdentities.kind, "email"), eq(userIdentities.value, email)))
    .limit(1);
  if (row) return row.user;
  // An account created by an older deployment may not have its identity row yet.
  const u = await db.query.users.findFirst({ where: eq(users.email, email) });
  if (u) await ensureIdentity(u.id, "email", email);
  return u ?? null;
}

/** Whether a value is already a sign-in method of another account. */
async function usedByAnother(kind: Kind, value: string, userId: string): Promise<boolean> {
  const identity = await db.query.userIdentities.findFirst({
    columns: { userId: true },
    where: and(eq(userIdentities.kind, kind), eq(userIdentities.value, value)),
  });
  if (identity) return identity.userId !== userId;
  if (kind !== "email") return false;
  const primary = await db.query.users.findFirst({ columns: { id: true }, where: and(eq(users.email, value), ne(users.id, userId)) });
  return Boolean(primary);
}

/**
 * Signs in with an email address (a sign-in link was used): the account it belongs to, or a new account.
 * Attribution is only recorded when the account is created.
 */
export async function signInWithEmail(email: string, attribution: { signupSource: string | null; signupCampaign: string | null }): Promise<User> {
  const existing = await findUserByEmail(email);
  if (existing) {
    await markUsed("email", email);
    return existing;
  }
  await db.insert(users).values({ email, ...attribution }).onConflictDoNothing({ target: users.email });
  const user = await db.query.users.findFirst({ where: eq(users.email, email) });
  if (!user) throw new Error("user upsert failed");
  await ensureIdentity(user.id, "email", email);
  await markUsed("email", email);
  return user;
}

// ---------- security notices ----------

/**
 * Tells every address on the account (and `extra`, e.g. an address just removed) that its sign-in methods changed,
 * so a change nobody expected is noticed. Never fails the change itself.
 */
async function notify(user: Pick<User, "id" | "email" | "name">, change: string, extra: string[] = []) {
  const to = [...new Set([...(await accountEmails(user)), ...extra])];
  for (const address of to) {
    await sendEmail(securityNoticeEmail({ to: address, name: user.name, change })).catch((err) =>
      log({ level: "warn", source: "email", name: "identity.notice_failed", error: err, userId: user.id }),
    );
  }
}

// ---------- adding an email address ----------

export type StartResult = { error?: string; sentTo?: string };

/** Emails a confirmation link to an address someone wants to add. It is only added once confirmed. */
export async function startEmailVerification(user: User, email: string): Promise<StartResult> {
  const mine = await listIdentities(user);
  if (email === user.email || mine.some((i) => i.kind === "email" && i.value === email)) return { error: "This address is already on your account." };
  if (mine.filter((i) => i.kind === "email").length >= MAX_EMAILS) return { error: `You can have up to ${MAX_EMAILS} email addresses.` };
  if (await usedByAnother("email", email, user.id)) return { error: "This address is used by another Loose Ends account." };
  if (!(await allow(`identity:add_email:${user.id}`, 10, 86_400))) return { error: "You asked to add too many addresses today. Please try again tomorrow." };
  const { token, hash } = newToken();
  await db.insert(emailVerifications).values({
    tokenHash: hash,
    userId: user.id,
    email,
    expiresAt: new Date(Date.now() + EMAIL_VERIFICATION_HOURS * 3_600_000),
  });
  await sendEmail(emailVerificationEmail({ to: email, accountEmail: user.email, link: `${appUrl()}/auth/confirm-email?token=${encodeURIComponent(token)}` }), { by: user });
  return { sentTo: email };
}

/** A pending confirmation link: which address, for which account. Null when used, expired or unknown. */
export async function peekEmailVerification(token: string) {
  const row = await db.query.emailVerifications.findFirst({
    where: and(eq(emailVerifications.tokenHash, hashToken(token)), isNull(emailVerifications.usedAt), gt(emailVerifications.expiresAt, new Date())),
  });
  if (!row) return null;
  const owner = await db.query.users.findFirst({ columns: { id: true, email: true }, where: eq(users.id, row.userId) });
  return owner ? { email: row.email, userId: row.userId, accountEmail: owner.email } : null;
}

export type ConfirmEmailResult = "added" | "expired" | "wrong_account" | "taken" | "limit";

/**
 * Adds the address, when the link is valid and the person confirming is signed in to the account that asked for it
 * (so nobody can be tricked into attaching their address to someone else's account).
 */
export async function confirmEmailVerification(token: string, signedIn: User): Promise<ConfirmEmailResult> {
  const pending = await peekEmailVerification(token);
  if (!pending) return "expired";
  if (pending.userId !== signedIn.id) return "wrong_account";
  const [used] = await db
    .update(emailVerifications)
    .set({ usedAt: new Date() })
    .where(and(eq(emailVerifications.tokenHash, hashToken(token)), isNull(emailVerifications.usedAt)))
    .returning();
  if (!used) return "expired";
  if (await usedByAnother("email", used.email, signedIn.id)) return "taken";
  const mine = await listIdentities(signedIn);
  if (mine.some((i) => i.kind === "email" && i.value === used.email)) return "added";
  if (mine.filter((i) => i.kind === "email").length >= MAX_EMAILS) return "limit";
  const [added] = await db.insert(userIdentities).values({ userId: signedIn.id, kind: "email", value: used.email }).onConflictDoNothing().returning();
  if (!added) return "taken";
  await notify(signedIn, `The email address ${used.email} was added. You can now sign in with it, and check-in reminders go to it too.`);
  return "added";
}

// ---------- phone codes ----------

const phoneKey = (phone: string) => hashToken(`phone:${phone}`).slice(0, 32);
const codeHash = (id: string, code: string) => hashToken(`phone-code:${id}:${code}`);

/** Limits on codes sent: they cost money and reach a real phone. The site-wide daily budget is in budget-rules.ts. */
const CODE_LIMITS = {
  perPhoneHour: 5,
  perPhoneDay: 10,
  perIpHour: 20,
  /** Wrong guesses are capped per phone across all its codes, so codes can't be guessed by asking for many. */
  checksPerPhoneDay: 10,
  checksPerIpHour: 30,
};

class TooMany extends Error {}

/** Limits per number and per network address: counted for every request, whether or not the number is known. */
async function allowCodeRequest(phone: string): Promise<boolean> {
  const ip = await clientKey();
  const key = phoneKey(phone);
  return (
    (await allow(`phone:send_hour:${key}`, CODE_LIMITS.perPhoneHour, 3600)) &&
    (await allow(`phone:send_day:${key}`, CODE_LIMITS.perPhoneDay, 86_400)) &&
    (!ip || (await allow(`phone:send_ip:${ip}`, CODE_LIMITS.perIpHour, 3600))) &&
    (!ip || (await allow(`phone:send_ip_day:${ip}`, PERSONAL.phoneCodesPerIp, DAY_SECONDS)))
  );
}

async function allowCodeCheck(phone: string): Promise<boolean> {
  const ip = await clientKey();
  return (
    (await allow(`phone:check_day:${phoneKey(phone)}`, CODE_LIMITS.checksPerPhoneDay, 86_400)) &&
    (!ip || (await allow(`phone:check_ip:${ip}`, CODE_LIMITS.checksPerIpHour, 3600)))
  );
}

/** Creates a code and sends it. Only the newest code for a phone and purpose works. Throws TooMany or a send error. */
async function sendCode(userId: string, phone: string, purpose: "login" | "verify") {
  // The site-wide budget only counts codes really sent (they're what costs money).
  if (!(await allowCodeRequest(phone)) || !(await spendPhoneCode())) throw new TooMany();
  const id = randomUUID();
  const code = String(randomInt(0, 10 ** CODE_DIGITS)).padStart(CODE_DIGITS, "0");
  await db.insert(phoneCodes).values({ id, phone, userId, purpose, codeHash: codeHash(id, code), expiresAt: new Date(Date.now() + CODE_MINUTES * 60_000) });
  try {
    await sendPhoneCode(phone, code);
  } catch (err) {
    await db.delete(phoneCodes).where(eq(phoneCodes.id, id));
    log({ level: "error", source: "server", name: "identity.code_send_failed", error: err, userId });
    throw err;
  }
}

/** Checks a code against the newest live code for this phone and purpose. Every check counts as an attempt. */
async function checkCode(phone: string, purpose: "login" | "verify", code: string, userId?: string) {
  if (!(await allowCodeCheck(phone))) throw new TooMany();
  const now = new Date();
  const [latest] = await db
    .select()
    .from(phoneCodes)
    .where(and(eq(phoneCodes.phone, phone), eq(phoneCodes.purpose, purpose), userId ? eq(phoneCodes.userId, userId) : undefined))
    .orderBy(desc(phoneCodes.createdAt))
    .limit(1);
  if (!latest || latest.usedAt || latest.expiresAt <= now || latest.attempts >= CODE_ATTEMPTS) return null;
  const [counted] = await db
    .update(phoneCodes)
    .set({ attempts: sql`${phoneCodes.attempts} + 1` })
    .where(and(eq(phoneCodes.id, latest.id), isNull(phoneCodes.usedAt), lt(phoneCodes.attempts, CODE_ATTEMPTS)))
    .returning();
  if (!counted) return null;
  const expected = Buffer.from(counted.codeHash);
  const given = Buffer.from(codeHash(counted.id, code));
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  const [used] = await db
    .update(phoneCodes)
    .set({ usedAt: now })
    .where(and(eq(phoneCodes.id, counted.id), isNull(phoneCodes.usedAt)))
    .returning();
  return used ?? null;
}

// ---------- adding a phone ----------

/** Sends a code to a phone someone wants to add. It is only added once they type the code back. */
export async function startPhoneVerification(user: User, phone: string): Promise<StartResult> {
  const mine = await listIdentities(user);
  if (mine.some((i) => i.kind === "phone" && i.value === phone)) return { error: "This number is already on your account." };
  if (mine.filter((i) => i.kind === "phone").length >= MAX_PHONES) return { error: `You can have up to ${MAX_PHONES} phone numbers.` };
  if (await usedByAnother("phone", phone, user.id)) return { error: "This number is used by another Loose Ends account." };
  try {
    await sendCode(user.id, phone, "verify");
  } catch (err) {
    if (err instanceof TooMany) return { error: "We can't send a code to this number right now. Please try again later." };
    return { error: "We couldn't send a WhatsApp message to this number. Check it has WhatsApp, then try again." };
  }
  return { sentTo: phone };
}

export async function confirmPhoneVerification(user: User, phone: string, code: string): Promise<{ error?: string; ok?: boolean }> {
  let used;
  try {
    used = await checkCode(phone, "verify", code, user.id);
  } catch (err) {
    if (err instanceof TooMany) return { error: "Too many tries. Please wait and ask for a new code." };
    throw err;
  }
  if (!used) return { error: "That code is wrong or has expired." };
  if (await usedByAnother("phone", phone, user.id)) return { error: "This number is used by another Loose Ends account." };
  const mine = await listIdentities(user);
  if (!mine.some((i) => i.kind === "phone" && i.value === phone)) {
    if (mine.filter((i) => i.kind === "phone").length >= MAX_PHONES) return { error: `You can have up to ${MAX_PHONES} phone numbers.` };
    const [added] = await db.insert(userIdentities).values({ userId: user.id, kind: "phone", value: phone }).onConflictDoNothing().returning();
    if (!added) return { error: "This number is used by another Loose Ends account." };
    await notify(user, `The phone number ${maskPhone(phone)} was added. You can now sign in with a code sent to it on WhatsApp.`);
  }
  return { ok: true };
}

// ---------- signing in with a phone ----------

/**
 * Sends a sign-in code if the number belongs to an account. The answer is the same either way, so the form can't
 * be used to find out whose number is registered.
 */
export async function requestPhoneSignIn(phone: string): Promise<"sent" | "limited"> {
  const found = await db
    .select({ userId: userIdentities.userId, suspendedAt: users.suspendedAt })
    .from(userIdentities)
    .innerJoin(users, eq(users.id, userIdentities.userId))
    .where(and(eq(userIdentities.kind, "phone"), eq(userIdentities.value, phone)))
    .limit(1);
  // A suspended account's number is treated like an unknown one: no code is sent.
  const identity = found[0] && !found[0].suspendedAt ? found[0] : null;
  if (!identity) {
    // Same limits as a real send, and about as long as one takes, so an unknown number behaves like a known one.
    const allowed = (await allowCodeRequest(phone)) && (await phoneCodesLeft());
    await new Promise((resolve) => setTimeout(resolve, 250 + randomInt(0, 500)));
    return allowed ? "sent" : "limited";
  }
  try {
    await sendCode(identity.userId, phone, "login");
  } catch (err) {
    if (err instanceof TooMany) return "limited";
    throw err;
  }
  return "sent";
}

/** The account a correct sign-in code opens, or null. Throws TooMany after too many tries. */
export async function verifyPhoneSignIn(phone: string, code: string): Promise<User | null> {
  const used = await checkCode(phone, "login", code);
  if (!used) return null;
  // The number must still be on that account (it may have been removed after the code was sent).
  const identity = await db.query.userIdentities.findFirst({
    where: and(eq(userIdentities.kind, "phone"), eq(userIdentities.value, phone), eq(userIdentities.userId, used.userId)),
  });
  if (!identity) return null;
  await markUsed("phone", phone);
  return (await db.query.users.findFirst({ where: eq(users.id, used.userId) })) ?? null;
}

export { TooMany as TooManyCodes };

// ---------- removing and choosing the primary address ----------

const TOO_MANY_CHANGES = "You've changed your sign-in methods a lot today. Please try again tomorrow.";

/** Each change emails every address on the account, so changes are limited per day. */
const allowChange = (userId: string) => allow(KEYS.identityChanges(userId), PERSONAL.identityChanges, DAY_SECONDS, { userId });

export async function removeIdentity(user: User, id: string): Promise<{ error?: string; ok?: boolean }> {
  const identity = await db.query.userIdentities.findFirst({ where: and(eq(userIdentities.id, id), eq(userIdentities.userId, user.id)) });
  if (!identity) return { error: "This sign-in method is no longer on your account." };
  if (identity.kind === "email" && identity.value === user.email) {
    return { error: "This is your primary address. Make another address primary first." };
  }
  if (!(await allowChange(user.id))) return { error: TOO_MANY_CHANGES };
  await db.delete(userIdentities).where(and(eq(userIdentities.id, id), eq(userIdentities.userId, user.id)));
  if (identity.kind === "phone") await db.delete(phoneCodes).where(eq(phoneCodes.phone, identity.value));
  const what = identity.kind === "email" ? `The email address ${identity.value} was removed` : `The phone number ${maskPhone(identity.value)} was removed`;
  await notify(user, `${what}. It can no longer be used to sign in.`, identity.kind === "email" ? [identity.value] : []);
  return { ok: true };
}

/** Makes a verified address the primary one: where receipts and renewal reminders go, and the name on the account. */
export async function makePrimary(user: User, id: string): Promise<{ error?: string; ok?: boolean }> {
  const identity = await db.query.userIdentities.findFirst({ where: and(eq(userIdentities.id, id), eq(userIdentities.userId, user.id)) });
  if (!identity || identity.kind !== "email") return { error: "Only an email address on your account can be primary." };
  if (identity.value === user.email) return { ok: true };
  if (!(await allowChange(user.id))) return { error: TOO_MANY_CHANGES };
  try {
    await db.update(users).set({ email: identity.value }).where(eq(users.id, user.id));
  } catch {
    return { error: "This address can't be made primary. Please contact support." };
  }
  await ensureIdentity(user.id, "email", user.email); // the old primary stays a sign-in address
  await notify({ ...user, email: identity.value }, `Your primary email address is now ${identity.value} (it was ${user.email}).`);
  return { ok: true };
}

/** Deletes codes and links that have served their purpose (daily job). */
export async function identityHousekeeping(): Promise<void> {
  const dayAgo = new Date(Date.now() - 86_400_000);
  await db.delete(phoneCodes).where(lt(phoneCodes.createdAt, dayAgo));
  await db.delete(emailVerifications).where(lt(emailVerifications.expiresAt, dayAgo));
}
