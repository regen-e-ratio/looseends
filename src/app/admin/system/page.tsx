import { desc, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import { adminEmails, fmt, requireAdmin } from "@/lib/admin";
import { checkoutSettings, webhookSecret } from "@/lib/billing";
import { appUrl } from "@/lib/config";
import { emailProvider } from "@/lib/email";
import { messagingProvider } from "@/lib/messaging";
import { budgetUsage } from "@/lib/budget";
import { BUDGET_ENV, PERSONAL } from "@/lib/budget-rules";
import { adminClearRateLimitsAction, adminRunCronAction } from "@/app/actions/admin";
import { Alert, Badge, Card, PageHeader } from "@/components/ui";
import { DataTable, Dl, Td } from "@/components/admin/table";
import { OpButton } from "@/components/admin/op-button";
import { LevelBadge } from "@/components/admin/events";
import { cronRuns, eventStats, webVitals } from "@/lib/log-queries";

export const dynamic = "force-dynamic";

/** "Good" thresholds from web.dev. */
const VITAL_TARGETS: Record<string, string> = { LCP: "≤ 2500 ms", INP: "≤ 200 ms", CLS: "≤ 0.1", FCP: "≤ 1800 ms", TTFB: "≤ 800 ms" };

function Check({ ok, children }: { ok: boolean; children: React.ReactNode }) {
  return <Badge tone={ok ? "green" : "red"}>{children}</Badge>;
}

export default async function AdminSystem({ searchParams }: PageProps<"/admin/system">) {
  await requireAdmin();
  const sp = await searchParams;
  const provider = emailProvider();
  const payments = checkoutSettings()?.environment ?? "off";
  const leases = await db.select().from(schema.jobLeases);
  const limits = await db
    .select()
    .from(schema.rateLimits)
    .where(sql`${schema.rateLimits.windowStart} > now() - interval '1 day'`)
    .orderBy(desc(schema.rateLimits.count))
    .limit(30);
  const [migrations] = (await db.execute(sql`select count(*)::int as n from drizzle.__drizzle_migrations`).catch(() => [{ n: null }])) as unknown as { n: number | null }[];
  const runs = await cronRuns(14);
  const usage = await budgetUsage();
  const envOf: Record<string, string> = {
    signin_emails: BUDGET_ENV.signinEmailsPerDay,
    user_emails: BUDGET_ENV.userEmailsPerDay,
    system_emails: BUDGET_ENV.systemEmailsAlert,
    phone_codes: BUDGET_ENV.phoneCodesPerDay,
    events: BUDGET_ENV.eventsPerDay,
  };
  // The accounts that triggered the most emails today (counters are keyed by user id).
  const topSenders = (await db.execute(
    sql`select r.count, u.id, u.email from ${schema.rateLimits} r join ${schema.users} u on r.key = 'mail:user:' || u.id::text
        where r.window_start = date_trunc('day', now() at time zone 'utc') at time zone 'utc' order by r.count desc limit 5`,
  )) as unknown as { count: number; id: string; email: string }[];
  const stats = await eventStats();
  const vitals = await webVitals(7);
  let ran: unknown = null;
  try {
    ran = typeof sp.ran === "string" ? JSON.parse(sp.ran) : null;
  } catch {}

  return (
    <div className="space-y-6">
      <PageHeader title="System" description="Configuration, the daily job and rate limits." />
      {ran !== null && <Alert tone="success">Daily check finished: <code className="text-xs">{JSON.stringify(ran)}</code></Alert>}
      {typeof sp.cleared === "string" && <Alert tone="success">Cleared {sp.cleared} rate-limit counters.</Alert>}

      <Card>
        <h2 className="mb-4 text-lg font-semibold">Configuration</h2>
        <Dl
          rows={[
            ["Site address", appUrl()],
            ["Environment", process.env.VERCEL_ENV ?? process.env.NODE_ENV ?? "unknown"],
            ["Email", <Check key="e" ok={provider !== "console"}>{provider}</Check>],
            ["Sender", process.env.EMAIL_FROM || "not set (onboarding@resend.dev)"],
            [
              "Phone sign-in (WhatsApp)",
              <span key="ph">
                {messagingProvider()}
                <span className="font-normal text-stone-500"> · optional; set the WHATSAPP_* variables to turn it on (SETUP.md)</span>
              </span>,
            ],
            ["Payments", <Check key="p" ok={payments !== "off"}>{payments}</Check>],
            ["Paddle webhook secret", <Check key="w" ok={!!webhookSecret()}>{webhookSecret() ? "set" : "missing"}</Check>],
            ["Encryption key", <Check key="k" ok={(process.env.ENCRYPTION_KEY?.length ?? 0) >= 32}>{(process.env.ENCRYPTION_KEY?.length ?? 0) >= 32 ? "set" : "missing or short"}</Check>],
            ["Cron secret", <Check key="c" ok={!!process.env.CRON_SECRET}>{process.env.CRON_SECRET ? "set" : "missing"}</Check>],
            ["Legal name on terms", process.env.LEGAL_NAME || "not set"],
            ["Database migrations applied", migrations?.n ?? "unknown"],
            ["Back-office admins", adminEmails().join(", ")],
          ]}
        />
      </Card>

      <Card>
        <h2 className="mb-1 text-lg font-semibold">Daily limits</h2>
        <p className="mb-4 text-sm text-stone-600">
          What anyone can make the app send or store today (resets at midnight UTC). At 80% and at the limit, admins get an email. Reminders and
          releases are never blocked: their row only warns. Change a limit with the variable shown, in Vercel.
        </p>
        <DataTable head={["Today", "Used", "Limit", "Variable"]} empty={false}>
          {usage.map((b) => {
            const pct = b.limit ? b.used / b.limit : 0;
            return (
              <tr key={b.name}>
                <Td>{b.label}</Td>
                <Td className="tabular-nums">
                  <Badge tone={pct >= 1 ? "red" : pct >= 0.8 ? "amber" : "green"}>{b.used}</Badge>
                </Td>
                <Td className="tabular-nums">{b.limit ?? "—"}</Td>
                <Td>
                  <code className="text-xs">{envOf[b.name]}</code>
                </Td>
              </tr>
            );
          })}
        </DataTable>
        <p className="mt-4 text-sm text-stone-600">
          Per person: {PERSONAL.userEmailsFree} emails a day without a subscription, {PERSONAL.userEmailsMember} with one, {PERSONAL.userEmailsPerIp} for
          all accounts on one network; {PERSONAL.signinPerAddress} sign-in emails a day to one address; {PERSONAL.writesPerHour} changes an hour.
        </p>
        {topSenders.length > 0 && (
          <div className="mt-3 text-sm">
            <span className="text-stone-500">Most emails triggered today: </span>
            {topSenders.map((t, i) => (
              <span key={t.id}>
                {i > 0 && " · "}
                <a href={`/admin/users/${t.id}`} className="text-teal-700 hover:underline">
                  {t.email}
                </a>{" "}
                ({t.count})
              </span>
            ))}
          </div>
        )}
      </Card>

      <Card>
        <h2 className="mb-1 text-lg font-semibold">Daily release-switch check</h2>
        <p className="mb-4 text-sm text-stone-600">
          Vercel runs it every day. Running it now sends any reminders that are due and releases vaults whose time has come — exactly what the
          scheduled run would do.
        </p>
        <div className="mb-4 text-sm">
          {leases.length === 0
            ? "It hasn't run on this database yet."
            : leases.map((l) => (
                <div key={l.name}>
                  Lock <span className="font-mono">{l.name}</span>: {l.lockedUntil > new Date() ? `held until ${fmt(l.lockedUntil)} (running)` : "free"}
                </div>
              ))}
        </div>
        <OpButton action={adminRunCronAction} fields={{}} variant="primary" confirm="Run the daily check now? It may send emails and release vaults that are due.">
          Run it now
        </OpButton>
        <h3 className="mb-2 mt-6 font-semibold">Scheduled runs, last 14 days</h3>
        <p className="mb-3 text-sm text-stone-600">Runs started with the button above aren&apos;t listed (they&apos;re in the audit log).</p>
        <DataTable head={["When", "Result", "Summary", "Took"]} empty={runs.length === 0}>
          {runs.map((r) => (
            <tr key={r.id}>
              <Td className="whitespace-nowrap">
                <a href={`/admin/logs/${r.id}`} className="text-teal-700 hover:underline">
                  {fmt(r.at)}
                </a>
              </Td>
              <Td>
                <LevelBadge level={r.name === "cron.run" ? "info" : "error"} />
              </Td>
              <Td className="max-w-xl break-words">{r.message ?? "—"}</Td>
              <Td className="whitespace-nowrap tabular-nums">{r.durationMs != null ? `${(r.durationMs / 1000).toFixed(1)} s` : "—"}</Td>
            </tr>
          ))}
        </DataTable>
      </Card>

      <Card>
        <h2 className="mb-4 text-lg font-semibold">Event log</h2>
        <Dl
          rows={[
            ["Stored events", `${stats.total.toLocaleString("en")} (${(stats.tableBytes / 1024 / 1024).toFixed(1)} MB with indexes)`],
            ["Kept", "14 days; errors 90 days; at most 200,000 events (pruned by the daily job)"],
            ["Alerts", `New errors email ${adminEmails().join(", ") || "nobody (ADMIN_EMAILS is empty)"}, at most once an hour, plus a daily digest`],
          ]}
        />
        <p className="mt-4 text-sm text-stone-600">
          To check that errors are recorded and alerts arrive,{" "}
          <a href="/admin/system/test-error" className="font-medium text-teal-700 hover:underline">
            open a page that fails on purpose
          </a>
          . It shows the error page, then appears under Errors (and emails you, unless an alert went out in the last hour).
        </p>
        <h3 className="mb-2 mt-6 font-semibold">Page speed, last 7 days (75th percentile, half of page loads sampled)</h3>
        <DataTable head={["Metric", "p75", "Reports", "Target"]} empty={vitals.length === 0}>
          {vitals.map((v) => (
            <tr key={v.name}>
              <Td mono>{v.name}</Td>
              <Td className="tabular-nums">{v.name === "CLS" ? v.p75.toFixed(3) : `${Math.round(v.p75)} ms`}</Td>
              <Td className="tabular-nums">{v.n}</Td>
              <Td className="text-stone-500">{VITAL_TARGETS[v.name] ?? "—"}</Td>
            </tr>
          ))}
        </DataTable>
      </Card>

      <Card>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold">Rate limits (last 24 h)</h2>
          {limits.length > 0 && (
            <OpButton action={adminClearRateLimitsAction} fields={{}} confirm="Reset every rate-limit counter?">
              Reset all counters
            </OpButton>
          )}
        </div>
        <p className="mb-3 text-sm text-stone-600">If someone is blocked from signing in or sending emails, resetting the counters lets them try again at once.</p>
        <DataTable head={["Key", "Window", "Count"]} empty={limits.length === 0}>
          {limits.map((l) => (
            <tr key={`${l.key}-${l.windowStart.toISOString()}`}>
              <Td mono>{l.key}</Td>
              <Td className="whitespace-nowrap">{fmt(l.windowStart)}</Td>
              <Td className="tabular-nums">{l.count}</Td>
            </tr>
          ))}
        </DataTable>
      </Card>
    </div>
  );
}
