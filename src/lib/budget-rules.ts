import type { EmailKind } from "./email";

/**
 * How much anyone can make the app send or store, so a script or an abusive user can't run up costs or fill the
 * database. Pure rules (unit-tested); counting lives in budget.ts. Every limit resets at midnight UTC unless it
 * says otherwise.
 */

/**
 * Who can make an email go out:
 * - "signin": anyone, signed in or not (sign-in links).
 * - "user": a signed-in person, whenever they like (contact notifications, claim links, test reminders,
 *   confirmation links for a new address).
 * - "system": the app itself, on a schedule or as a consequence nobody can repeat at will (check-in reminders,
 *   releases, renewal reminders, security notices, alerts). Never blocked: the service's promise depends on them.
 */
export type Pool = "signin" | "user" | "system";

export const EMAIL_POOL: Record<EmailKind, Pool> = {
  login: "signin",
  email_verification: "user",
  contact_added: "user",
  claim_invite: "user",
  reminder: "system", // a test reminder is sent as "user" (see sendReminder)
  claim_pending: "system",
  claim_rejected: "system",
  release: "system",
  released_notice: "system",
  renewal_reminder: "system",
  security_notice: "system",
  error_alert: "system",
  daily_digest: "system",
  limit_alert: "system",
};

const DEFAULTS = {
  /** Sign-in links a day, site-wide. */
  signinEmailsPerDay: 500,
  /** Emails signed-in people can trigger a day, site-wide. */
  userEmailsPerDay: 500,
  /** Not a limit: above this many system emails a day, the admins are told (something may be looping). */
  systemEmailsAlert: 500,
  /** WhatsApp codes a day, site-wide (each one costs money). */
  phoneCodesPerDay: 100,
  /** Rows written to the event log a day (cron runs are always kept). */
  eventsPerDay: 20_000,
} as const;

export type Budgets = { -readonly [K in keyof typeof DEFAULTS]: number };

const ENV: Record<keyof Budgets, string> = {
  signinEmailsPerDay: "SIGNIN_EMAILS_PER_DAY",
  userEmailsPerDay: "USER_EMAILS_PER_DAY",
  systemEmailsAlert: "SYSTEM_EMAILS_ALERT",
  phoneCodesPerDay: "PHONE_CODES_PER_DAY",
  eventsPerDay: "EVENTS_PER_DAY",
};

/** The site-wide budgets: the defaults, or whole numbers set in the environment (anything else is ignored). */
export function budgets(env: Record<string, string | undefined> = process.env): Budgets {
  const out = { ...DEFAULTS } as Budgets;
  for (const key of Object.keys(ENV) as (keyof Budgets)[]) {
    const raw = env[ENV[key]]?.trim();
    if (raw && /^\d{1,7}$/.test(raw)) out[key] = Number(raw);
  }
  return out;
}

export const BUDGET_ENV = ENV;

/** What one person (or one network address) can do. */
export const PERSONAL = {
  /** Emails a signed-in person can trigger a day: lower without a subscription (high review item 7). */
  userEmailsFree: 30,
  userEmailsMember: 100,
  /** The same, for all accounts behind one network address together. */
  userEmailsPerIp: 150,
  /** Sign-in links to one address a day (on top of 5 per 15 minutes). */
  signinPerAddress: 10,
  /** Sign-in links requested from one network address a day (on top of 20 an hour). */
  signinPerIp: 60,
  /** WhatsApp codes requested from one network address a day (on top of 20 an hour). */
  phoneCodesPerIp: 30,
  /** Removing a sign-in method or changing the primary address, per account a day (each one emails every address). */
  identityChanges: 10,
  /** Saves and deletes per account an hour (vault, contacts, settings, setup). Checking in is never limited. */
  writesPerHour: 300,
} as const;

export function userEmailLimit(access: "member" | "frozen" | "none"): number {
  return access === "member" ? PERSONAL.userEmailsMember : PERSONAL.userEmailsFree;
}

export const DAY_SECONDS = 86_400;

/** The counter keys (rate_limits.key), so the back office and tests read the same counters the app writes. */
export const KEYS = {
  emailPool: (pool: Pool) => `budget:email:${pool}`,
  phoneCodes: "budget:phone_codes",
  events: "budget:events",
  userEmails: (userId: string) => `mail:user:${userId}`,
  userEmailsIp: (ip: string) => `mail:ip:${ip}`,
  signinAddress: (email: string) => `login:email_day:${email}`,
  signinIpDay: (ip: string) => `login:ip_day:${ip}`,
  identityChanges: (userId: string) => `identity:change:${userId}`,
  writes: (userId: string) => `write:user:${userId}`,
} as const;

/** Start of the current fixed window, as rate_limits.window_start stores it. */
export function windowStart(windowSeconds: number, now = Date.now()): Date {
  const ms = windowSeconds * 1000;
  return new Date(Math.floor(now / ms) * ms);
}

/**
 * Which alert, if any, a counter that just reached `count` should raise: once when it passes 80% of `limit`, once
 * when it is first refused.
 */
export function crossing(count: number, limit: number, by = 1): "nearly" | "reached" | null {
  const nearly = Math.ceil(limit * 0.8);
  if (count > limit && count - by <= limit) return "reached";
  if (count >= nearly && count - by < nearly && limit > 0) return "nearly";
  return null;
}
