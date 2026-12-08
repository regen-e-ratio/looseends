import Link from "next/link";
import { desc, eq, or, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import { fmt } from "@/lib/admin";
import { Card, PageHeader } from "@/components/ui";
import { DataTable, Td } from "@/components/admin/table";
import { BillingBadge, EmailStatusBadge, SwitchBadge } from "@/components/admin/badges";

export const dynamic = "force-dynamic";

const { users, emailLog, billingEvents } = schema;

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
  const ago = (days: number) => sql.raw(`now() - interval '${days} days'`);
  const [u] = await db
    .select({
      total: sql<number>`count(*)::int`,
      week: sql<number>`count(*) filter (where ${users.createdAt} > ${ago(7)})::int`,
      month: sql<number>`count(*) filter (where ${users.createdAt} > ${ago(30)})::int`,
      onboarded: sql<number>`count(*) filter (where ${users.onboardedAt} is not null)::int`,
      switchOn: sql<number>`count(*) filter (where ${users.switchEnabled})::int`,
      warning: sql<number>`count(*) filter (where ${users.switchEnabled} and ${users.switchStatus} = 'warning')::int`,
      triggered: sql<number>`count(*) filter (where ${users.switchStatus} = 'triggered')::int`,
      members: sql<number>`count(*) filter (where ${users.billingStatus} in ('active','trialing','past_due'))::int`,
      pastDue: sql<number>`count(*) filter (where ${users.billingStatus} = 'past_due')::int`,
      ended: sql<number>`count(*) filter (where ${users.billingStatus} in ('canceled','paused'))::int`,
      cancelling: sql<number>`count(*) filter (where ${users.billingCancelsAt} is not null and ${users.billingStatus} <> 'canceled')::int`,
    })
    .from(users);
  const [e] = await db
    .select({
      day: sql<number>`count(*) filter (where ${emailLog.createdAt} > ${ago(1)})::int`,
      failedWeek: sql<number>`count(*) filter (where ${emailLog.status} = 'failed' and ${emailLog.createdAt} > ${ago(7)})::int`,
    })
    .from(emailLog);
  const [p] = await db
    .select({
      week: sql<number>`count(*) filter (where ${billingEvents.receivedAt} > ${ago(7)})::int`,
      problems: sql<number>`count(*) filter (where ${billingEvents.outcome} <> 'applied' and ${billingEvents.outcome} <> 'ignored' and ${billingEvents.receivedAt} > ${ago(30)})::int`,
    })
    .from(billingEvents);

  const recent = await db.select().from(users).orderBy(desc(users.createdAt)).limit(8);
  const attention = await db
    .select()
    .from(users)
    .where(or(sql`${users.switchEnabled} and ${users.switchStatus} <> 'active'`, eq(users.billingStatus, "past_due")))
    .orderBy(desc(users.warningStartedAt))
    .limit(20);
  const failed = await db
    .select()
    .from(emailLog)
    .where(sql`${emailLog.status} = 'failed' and ${emailLog.createdAt} > ${ago(7)}`)
    .orderBy(desc(emailLog.createdAt))
    .limit(5);
  const sources = await db
    .select({ source: users.signupSource, n: sql<number>`count(*)::int` })
    .from(users)
    .where(sql`${users.createdAt} > ${ago(30)}`)
    .groupBy(users.signupSource)
    .orderBy(desc(sql`count(*)`));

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
