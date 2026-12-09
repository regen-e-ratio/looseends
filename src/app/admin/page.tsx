import Link from "next/link";
import { desc } from "drizzle-orm";
import { db, schema } from "@/db";
import { fmt, requireAdmin } from "@/lib/admin";
import { listEmails, needsAttention, overviewStats, signupsBySource } from "@/lib/admin-queries";
import { eventStats } from "@/lib/log-queries";
import { marketingSummary } from "@/lib/marketing";
import { formatMoney } from "@/lib/marketing-rules";
import { Card, PageHeader } from "@/components/ui";
import { DataTable, Td } from "@/components/admin/table";
import { BillingBadge, EmailStatusBadge, SwitchBadge } from "@/components/admin/badges";

export const dynamic = "force-dynamic";


function Stat({ label, value, href, hint }: { label: string; value: number | string; href?: string; hint?: string }) {
  const body = (
    <Card className="h-full p-4 sm:p-4">
      <div className="text-xs font-medium uppercase tracking-wide text-stone-500">{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums">{value}</div>
      {hint && <div className="mt-0.5 text-xs text-stone-500">{hint}</div>}
    </Card>
  );
  return href ? (
    <Link href={href} className="block transition hover:-translate-y-0.5">
      {body}
    </Link>
  ) : (
    body
  );
}

export default async function AdminOverview() {
  await requireAdmin();
  const { users: u, emails: e, payments: p } = await overviewStats();
  const recent = await db.select().from(schema.users).orderBy(desc(schema.users.createdAt)).limit(8);
  const attention = await needsAttention();
  const ev = await eventStats();
  // The job runs daily; more than 26 hours since the last successful run means it was missed.
  const cronLate = !ev.lastCron || ev.lastCron.name !== "cron.run" || ev.lastCron.hoursAgo > 26;
  const failed = (await listEmails({ status: "failed", lastDays: 7, limit: 5, offset: 0 })).rows;
  const m = await marketingSummary(30);
  const sources = (await signupsBySource(30)).map((s) => ({ source: s.source, n: s.users }));

  return (
    <div className="space-y-8">
      <PageHeader title="Overview" description="Everything at a glance. Times are UTC." />

      <section className="grid grid-cols-2 gap-3 md:grid-cols-4 lg:grid-cols-6">
        <Stat label="Users" value={u.total} href="/admin/users" hint={`+${u.week} this week · +${u.month} in 30 days`} />
        <Stat label="Finished setup" value={u.onboarded} href="/admin/users?filter=onboarded" />
        <Stat label="Subscribers" value={u.members} href="/admin/users?filter=members" hint={`${u.cancelling} cancelling`} />
        <Stat label="Switches on" value={u.switchOn} href="/admin/users?filter=switch_on" />
        <Stat label="Reminding / claim" value={u.warning} href="/admin/users?filter=warning" />
        <Stat label="Released" value={u.triggered} href="/admin/users?filter=triggered" />
        <Stat label="Payment failed" value={u.pastDue} href="/admin/users?filter=past_due" />
        <Stat label="Subscription ended" value={u.ended} href="/admin/users?filter=ended" />
        <Stat label="Emails, 24 h" value={e.day} href="/admin/emails" />
        <Stat label="Failed emails, 7 d" value={e.failedWeek} href="/admin/emails?status=failed" />
        <Stat label="Paddle events, 7 d" value={p.week} href="/admin/payments" />
        <Stat label="Paddle problems, 30 d" value={p.problems} href="/admin/payments?problems=1" />
        <Stat label="Errors, 24 h" value={ev.errors24h} href="/admin/logs?level=error&hours=24" hint={`${ev.warnings24h} warnings`} />
        <Stat label="Open error groups" value={ev.openGroups} href="/admin/errors" />
        <Stat
          label="Campaign sign-ups, 30 d"
          value={m.signups}
          href="/admin/marketing"
          hint={`${m.running} running · ${formatMoney(m.spendCents)} spent · ${formatMoney(m.costPerActivated)} per activated`}
        />
        <Stat
          label="Daily job"
          value={!ev.lastCron ? "never ran" : cronLate ? (ev.lastCron.name === "cron.run" ? "late" : "failed") : "ok"}
          href="/admin/logs?name=cron.&hours=336"
          hint={ev.lastCron ? `last: ${fmt(ev.lastCron.at)}` : undefined}
        />
      </section>

      <section>
        <h2 className="mb-2 text-lg font-semibold">Needs attention</h2>
        <p className="mb-3 text-sm text-stone-600">Switches that are reminding, have a pending claim or were released, and failed payments.</p>
        <DataTable head={["User", "Switch", "Since", "Subscription"]} empty={attention.length === 0}>
          {attention.map((x) => (
            <tr key={x.id}>
              <Td>
                <Link href={`/admin/users/${x.id}`} className="font-medium text-teal-700 hover:underline">
                  {x.email}
                </Link>
              </Td>
              <Td>
                <SwitchBadge user={x} />
              </Td>
              <Td>{fmt(x.switchStatus === "triggered" ? x.triggeredAt : x.warningStartedAt)}</Td>
              <Td>
                <BillingBadge status={x.billingStatus} />
              </Td>
            </tr>
          ))}
        </DataTable>
      </section>

      <div className="grid gap-8 lg:grid-cols-2">
        <section>
          <h2 className="mb-3 text-lg font-semibold">Newest users</h2>
          <DataTable head={["Email", "Signed up", "Source"]} empty={recent.length === 0}>
            {recent.map((x) => (
              <tr key={x.id}>
                <Td>
                  <Link href={`/admin/users/${x.id}`} className="font-medium text-teal-700 hover:underline">
                    {x.email}
                  </Link>
                </Td>
                <Td>{fmt(x.createdAt)}</Td>
                <Td>{x.signupSource ?? "direct"}</Td>
              </tr>
            ))}
          </DataTable>
        </section>
        <section>
          <h2 className="mb-3 text-lg font-semibold">Sign-ups by source, 30 days</h2>
          <DataTable head={["Source", "Users"]} empty={sources.length === 0}>
            {sources.map((s) => (
              <tr key={s.source ?? "direct"}>
                <Td>{s.source ?? "direct / homepage"}</Td>
                <Td className="tabular-nums">{s.n}</Td>
              </tr>
            ))}
          </DataTable>
          {failed.length > 0 && (
            <>
              <h2 className="mb-3 mt-8 text-lg font-semibold">Failed emails, 7 days</h2>
              <DataTable head={["To", "Kind", "When", ""]}>
                {failed.map((m) => (
                  <tr key={m.id}>
                    <Td>{m.to}</Td>
                    <Td>{m.kind}</Td>
                    <Td>{fmt(m.createdAt)}</Td>
                    <Td>
                      <Link href={`/admin/emails/${m.id}`} className="text-teal-700 hover:underline">
                        <EmailStatusBadge status={m.status} />
                      </Link>
                    </Td>
                  </tr>
                ))}
              </DataTable>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
