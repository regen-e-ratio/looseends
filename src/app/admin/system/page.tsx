import { desc, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import { adminEmails, fmt } from "@/lib/admin";
import { checkoutSettings, webhookSecret } from "@/lib/billing";
import { appUrl } from "@/lib/config";
import { emailProvider } from "@/lib/email";
import { adminClearRateLimitsAction, adminRunCronAction } from "@/app/actions/admin";
import { Alert, Badge, Card, PageHeader } from "@/components/ui";
import { DataTable, Dl, Td } from "@/components/admin/table";
import { OpButton } from "@/components/admin/op-button";

export const dynamic = "force-dynamic";

function Check({ ok, children }: { ok: boolean; children: React.ReactNode }) {
  return <Badge tone={ok ? "green" : "red"}>{children}</Badge>;
}

export default async function AdminSystem({ searchParams }: PageProps<"/admin/system">) {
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
