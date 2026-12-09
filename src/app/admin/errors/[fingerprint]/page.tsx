import Link from "next/link";
import { notFound } from "next/navigation";
import { fmt, requireAdmin } from "@/lib/admin";
import { errorGroupDetail } from "@/lib/log-queries";
import { adminErrorStatusAction } from "@/app/actions/admin";
import { Alert, Card } from "@/components/ui";
import { DataTable, Dl, Td } from "@/components/admin/table";
import { OpButton } from "@/components/admin/op-button";
import { EventTable, GroupStatusBadge } from "@/components/admin/events";

export const dynamic = "force-dynamic";

export default async function AdminErrorGroup({ params, searchParams }: PageProps<"/admin/errors/[fingerprint]">) {
  await requireAdmin();
  const { fingerprint } = await params;
  if (!/^[0-9a-f]{16}$/.test(fingerprint)) notFound();
  const changed = (await searchParams).status;
  const d = await errorGroupDetail(fingerprint);
  if (!d) notFound();
  const { group: g } = d;
  const stack = d.recent.map((e) => (e.details as Record<string, unknown> | null)?.stack).find((s): s is string => typeof s === "string");
  const max = Math.max(1, ...d.daily.map((x) => x.n));
  const op = (status: string, label: string, variant: "primary" | "secondary" = "secondary") => (
    <OpButton action={adminErrorStatusAction} fields={{ fingerprint, status }} variant={variant}>
      {label}
    </OpButton>
  );
  return (
    <div className="space-y-6">
      <div>
        <Link href="/admin/errors" className="text-sm text-stone-500 hover:underline">
          ← Errors
        </Link>
        <h1 className="mt-1 font-mono text-xl font-semibold">{g.name}</h1>
        <p className="mt-1 whitespace-pre-wrap break-words text-stone-700">{g.message}</p>
      </div>
      {changed && <Alert tone="success">Marked {String(changed)}.</Alert>}
      {g.source === "client" && <Alert tone="warning">Reported by visitors&apos; browsers: this text is untrusted.</Alert>}
      <Card>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <Dl
            rows={[
              ["Status", <span key="s"><GroupStatusBadge status={g.status} /> {g.statusChangedBy && <span className="text-xs text-stone-500">{g.statusChangedBy}, {fmt(g.statusChangedAt)}</span>}</span>],
              ["Source", g.source],
              ["Seen", `${g.count} times, by ${d.affectedUsers} signed-in user${d.affectedUsers === 1 ? "" : "s"}`],
              ["First / last", `${fmt(g.firstSeen)} → ${fmt(g.lastSeen)}`],
              ["Route", g.route ?? "—"],
              ["Fingerprint", <span key="f" className="font-mono">{g.fingerprint}</span>],
            ]}
          />
          <div className="flex gap-2">
            {g.status !== "resolved" && op("resolved", "Resolve", "primary")}
            {g.status !== "muted" && op("muted", "Mute")}
            {g.status !== "open" && op("open", "Reopen")}
          </div>
        </div>
      </Card>
      <div className="grid gap-6 md:grid-cols-2">
        <Card>
          <h2 className="mb-3 font-semibold">Last 14 days</h2>
          {d.daily.length ? (
            <div className="space-y-1 text-xs">
              {d.daily.map((x) => (
                <div key={x.day} className="flex items-center gap-2">
                  <span className="w-20 font-mono text-stone-500">{x.day}</span>
                  <span className="h-3 rounded bg-red-400" style={{ width: `${(x.n / max) * 70}%` }} />
                  <span>{x.n}</span>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-sm text-stone-500">Not in the last 14 days.</p>
          )}
        </Card>
        <Card>
          <h2 className="mb-3 font-semibold">By release</h2>
          <DataTable head={["Release", "Count", "First", "Last"]} empty={d.releases.length === 0}>
            {d.releases.map((r) => (
              <tr key={r.release ?? "none"}>
                <Td mono>{r.release ?? "—"}</Td>
                <Td>{r.n}</Td>
                <Td className="whitespace-nowrap">{fmt(new Date(r.first))}</Td>
                <Td className="whitespace-nowrap">{fmt(new Date(r.last))}</Td>
              </tr>
            ))}
          </DataTable>
        </Card>
      </div>
      {stack && (
        <Card>
          <h2 className="mb-2 font-semibold">Stack trace (latest)</h2>
          <pre className="overflow-auto whitespace-pre-wrap break-all text-xs text-stone-700">{stack}</pre>
        </Card>
      )}
      <div>
        <h2 className="mb-2 font-semibold">Latest occurrences</h2>
        <EventTable rows={d.recent} />
      </div>
    </div>
  );
}
