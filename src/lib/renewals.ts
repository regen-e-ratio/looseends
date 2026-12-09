import "server-only";
import { and, eq, gt, isNull, lte, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import { renewalReminderEmail, sendEmail } from "./email";
import { log } from "./log";

const { users } = schema;

/** How long before a yearly renewal the reminder goes out (California asks for 15–45 days for yearly plans). */
export const RENEWAL_REMINDER_DAYS = 30;

/**
 * Emails every subscriber whose subscription renews within RENEWAL_REMINDER_DAYS, once per renewal date. Run by the
 * daily job. Subscriptions set to end (cancelled) get no reminder.
 */
export async function sendRenewalReminders(): Promise<{ sent: number; failed: number }> {
  const due = await db
    .select({ id: users.id, email: users.email, name: users.name, renewsOn: users.billingPeriodEndsAt })
    .from(users)
    .where(
      and(
        eq(users.billingStatus, "active"),
        isNull(users.billingCancelsAt),
        gt(users.billingPeriodEndsAt, sql`now() + interval '1 day'`),
        lte(users.billingPeriodEndsAt, sql`now() + make_interval(days => ${RENEWAL_REMINDER_DAYS})`),
        sql`${users.renewalReminderFor} is distinct from ${users.billingPeriodEndsAt}`,
      ),
    )
    .limit(500);
  let sent = 0;
  let failed = 0;
  for (const u of due) {
    if (!u.renewsOn) continue;
    // Claimed first, so a run that overlaps another can't send twice.
    const [claimed] = await db
      .update(users)
      // Copied inside the database: a round trip through a JS Date would drop microseconds.
      .set({ renewalReminderFor: sql`${users.billingPeriodEndsAt}` })
      .where(and(eq(users.id, u.id), sql`${users.renewalReminderFor} is distinct from ${users.billingPeriodEndsAt}`))
      .returning({ id: users.id });
    if (!claimed) continue;
    try {
      await sendEmail(renewalReminderEmail({ to: u.email, name: u.name, renewsOn: u.renewsOn }));
      sent++;
    } catch (err) {
      failed++;
      // Released again, so tomorrow's run retries.
      await db.update(users).set({ renewalReminderFor: null }).where(eq(users.id, u.id));
      log({ level: "warn", source: "cron", name: "billing.renewal_reminder_failed", error: err, userId: u.id });
    }
  }
  return { sent, failed };
}
