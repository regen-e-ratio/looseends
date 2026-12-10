import "server-only";
import { adminEmails } from "./admin";
import { dailyDigestEmail, errorAlertEmail, limitAlertEmail, sendEmail } from "./email";
import { BUDGET_ENV } from "./budget-rules";
import { digestData, unnotifiedGroups } from "./log-queries";
import { markNotified } from "./log";
import { marketingSummary } from "./marketing";
import { allow } from "./rate-limit";

/**
 * Emails the admins about new (or returning) errors: at most one email an hour, listing everything that is new since
 * the last one. Whatever arrives during the quiet hour goes out with the next alert or the daily digest.
 */
export async function alertNewErrors(): Promise<void> {
  const to = adminEmails();
  if (!to.length) return;
  const groups = await unnotifiedGroups();
  if (!groups.length) return;
  if (!(await allow("alert:errors", 1, 3600))) return;
  for (const address of to) await sendEmail(errorAlertEmail({ to: address, groups })).catch(() => {});
  await markNotified(groups.map((g) => g.fingerprint));
}

const LIMIT_ENV: Record<string, string> = {
  signin_emails: BUDGET_ENV.signinEmailsPerDay,
  user_emails: BUDGET_ENV.userEmailsPerDay,
  system_emails: BUDGET_ENV.systemEmailsAlert,
  phone_codes: BUDGET_ENV.phoneCodesPerDay,
  events: BUDGET_ENV.eventsPerDay,
};

/** Tells the admins a daily limit is nearly used or used up. At most one email an hour per limit and state. */
export async function alertLimit(a: { name: string; state: "nearly" | "reached"; label: string; count: number; limit: number; userId?: string }): Promise<void> {
  const to = adminEmails();
  if (!to.length) return;
  if (!(await allow(`alert:limit:${a.name}:${a.state}`, 1, 3600))) return;
  const envVar = a.userId ? undefined : LIMIT_ENV[a.name];
  for (const address of to) await sendEmail(limitAlertEmail({ to: address, ...a, envVar })).catch(() => {});
}

/** The daily summary, sent by the daily job. It doubles as a heartbeat: if it stops arriving, the job isn't running. */
export async function sendDailyDigest(): Promise<{ sentTo: number }> {
  const to = adminEmails();
  if (!to.length) return { sentTo: 0 };
  const m = await marketingSummary(1);
  const { budgetUsage } = await import("./budget");
  const digest = { ...(await digestData()), ...(m.running || m.visits || m.signups ? { marketing: m } : {}), budgets: await budgetUsage(1) };
  for (const address of to) await sendEmail(dailyDigestEmail({ to: address, digest }));
  // Whatever was waiting for the next hourly alert is covered by the digest.
  await markNotified((await unnotifiedGroups(100)).map((g) => g.fingerprint));
  return { sentTo: to.length };
}
