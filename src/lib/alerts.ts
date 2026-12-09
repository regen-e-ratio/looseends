import "server-only";
import { adminEmails } from "./admin";
import { dailyDigestEmail, errorAlertEmail, sendEmail } from "./email";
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

/** The daily summary, sent by the daily job. It doubles as a heartbeat: if it stops arriving, the job isn't running. */
export async function sendDailyDigest(): Promise<{ sentTo: number }> {
  const to = adminEmails();
  if (!to.length) return { sentTo: 0 };
  const m = await marketingSummary(1);
  const digest = { ...(await digestData()), ...(m.running || m.visits || m.signups ? { marketing: m } : {}) };
  for (const address of to) await sendEmail(dailyDigestEmail({ to: address, digest }));
  // Whatever was waiting for the next hourly alert is covered by the digest.
  await markNotified((await unnotifiedGroups(100)).map((g) => g.fingerprint));
  return { sentTo: to.length };
}
