import "server-only";
import type { User } from "@/db/schema";
import { accessLevel } from "./billing-rules";
import { DAY_SECONDS, EMAIL_POOL, KEYS, PERSONAL, budgets, crossing, userEmailLimit, type Pool } from "./budget-rules";
import type { EmailKind } from "./email";
import { RateLimited, clientKey, hit, peek } from "./rate-limit";
import { log } from "./log";

/**
 * The daily budgets (rules in budget-rules.ts). Every email goes through spendEmail before it is sent, so no new
 * feature can forget to count; WhatsApp codes go through spendPhoneCode; the event log through spendEvents.
 */

/** A budget is used up. The message is written for the person who hit it. */
export class OverBudget extends RateLimited {}

/** Whoever made the email go out, for per-person limits. */
export type Sender = Pick<User, "id" | "billingStatus">;

async function ipKey(): Promise<string | null> {
  try {
    return await clientKey();
  } catch {
    return null; // outside a request (the daily job, a webhook's follow-up work)
  }
}

/** Tells the admins once at 80% and once when a limit is first reached (at most one email per limit an hour). */
export async function watch(name: string, label: string, count: number, limit: number, opts: { by?: number; userId?: string } = {}) {
  const state = crossing(count, limit, opts.by);
  if (!state) return;
  log({
    level: "warn",
    source: "server",
    name: `limit.${state}`,
    message: `${label}: ${state === "reached" ? "limit reached" : "80% used"} (${limit} a day)`,
    userId: opts.userId,
    details: { limit: name, count, max: limit },
  });
  try {
    const { alertLimit } = await import("./alerts");
    await alertLimit({ name, state, label, count, limit, userId: opts.userId });
  } catch {
    // An alert must never stop what triggered it.
  }
}

const MESSAGES = {
  personal: (limit: number) => `You've reached today's limit of ${limit} emails. It resets at midnight UTC.`,
  network: "A lot of emails have been sent from your network today. Please try again tomorrow.",
  signin: "Sign-in emails are paused for today because of unusual activity. Please try again in a few hours.",
  user: "These emails are paused for today because of unusual activity. Please try again tomorrow.",
};

/** Counts one email against its budgets. Throws OverBudget, before anything is sent, when it must not go out. */
export async function spendEmail(kind: EmailKind, opts: { pool?: Pool; by?: Sender } = {}): Promise<void> {
  const pool = opts.pool ?? EMAIL_POOL[kind];
  const b = budgets();
  const key = KEYS.emailPool(pool);
  if (pool === "system") {
    // Never blocked: reminders and releases are the service. Counted, so a loop gets noticed.
    await watch("system_emails", "System emails (reminders, releases, notices)", await hit(key, DAY_SECONDS), b.systemEmailsAlert);
    return;
  }
  if (pool === "user" && opts.by) {
    const limit = userEmailLimit(accessLevel(opts.by));
    const n = await hit(KEYS.userEmails(opts.by.id), DAY_SECONDS);
    if (n > limit) {
      if (n === limit + 1) await watch("account_emails", "One account's emails", n, limit, { userId: opts.by.id });
      throw new OverBudget(MESSAGES.personal(limit));
    }
    const ip = await ipKey();
    if (ip && (await hit(KEYS.userEmailsIp(ip), DAY_SECONDS)) > PERSONAL.userEmailsPerIp) throw new OverBudget(MESSAGES.network);
  }
  const limit = pool === "signin" ? b.signinEmailsPerDay : b.userEmailsPerDay;
  const n = await hit(key, DAY_SECONDS);
  await watch(`${pool}_emails`, pool === "signin" ? "Sign-in emails" : "Emails people trigger (contacts, test reminders, confirmations)", n, limit);
  if (n > limit) throw new OverBudget(pool === "signin" ? MESSAGES.signin : MESSAGES.user);
}

/** Counts one WhatsApp code against the site-wide budget. False when it must not be sent. */
export async function spendPhoneCode(): Promise<boolean> {
  const limit = budgets().phoneCodesPerDay;
  const n = await hit(KEYS.phoneCodes, DAY_SECONDS);
  await watch("phone_codes", "WhatsApp codes", n, limit);
  return n <= limit;
}

/** Whether a code could still be sent today (without counting one). */
export async function phoneCodesLeft(): Promise<boolean> {
  return (await peek(KEYS.phoneCodes, DAY_SECONDS)) < budgets().phoneCodesPerDay;
}

/** Today's (or, with daysAgo, an earlier day's) use of every site-wide budget: back office, digest, MCP tools. */
export async function budgetUsage(daysAgo = 0) {
  const b = budgets();
  const at = Date.now() - daysAgo * DAY_SECONDS * 1000;
  const row = async (name: string, label: string, key: string, limit: number | null) => ({ name, label, used: await peek(key, DAY_SECONDS, at), limit });
  return Promise.all([
    row("signin_emails", "Sign-in emails", KEYS.emailPool("signin"), b.signinEmailsPerDay),
    row("user_emails", "Emails people trigger", KEYS.emailPool("user"), b.userEmailsPerDay),
    row("system_emails", "System emails (alert above)", KEYS.emailPool("system"), b.systemEmailsAlert),
    row("phone_codes", "WhatsApp codes", KEYS.phoneCodes, b.phoneCodesPerDay),
    row("events", "Event log rows", KEYS.events, b.eventsPerDay),
  ]);
}
