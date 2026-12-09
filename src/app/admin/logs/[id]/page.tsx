import Link from "next/link";
import { notFound } from "next/navigation";
import { fmt, requireAdmin } from "@/lib/admin";
import { isUuid } from "@/lib/admin-queries";
import { eventDetail } from "@/lib/log-queries";
import { Alert, Card } from "@/components/ui";
import { Dl } from "@/components/admin/table";
import { Json, LevelBadge, requestHref } from "@/components/admin/events";

export const dynamic = "force-dynamic";

export default async function AdminLogEvent({ params }: PageProps<"/admin/logs/[id]">) {
  await requireAdmin();
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const e = await eventDetail(id);
  if (!e) notFound();
  const { stack, ...details } = (e.details ?? {}) as Record<string, unknown>;
  return (
    <div className="space-y-6">
      <div>
        <Link href="/admin/logs" className="text-sm text-stone-500 hover:underline">
          ← Logs
        </Link>
        <h1 className="mt-1 font-mono text-xl font-semibold">{e.name}</h1>
      </div>
      {e.source === "client" && <Alert tone="warning">Sent by a visitor&apos;s browser: this text is untrusted.</Alert>}
      <Card>
        <Dl
          rows={[
            ["When", fmt(e.at)],
            ["Level", <LevelBadge key="l" level={e.level} />],
            ["Source", e.source],
            ["Message", <span key="m" className="whitespace-pre-wrap">{e.message ?? "—"}</span>],
            ["Route", e.route ? `${e.method ?? ""} ${e.route}` : "—"],
            ["Status / duration", `${e.status ?? "—"} / ${e.durationMs != null ? `${e.durationMs} ms` : "—"}`],
            [
              "User",
              e.userId ? (
                <Link key="u" href={`/admin/users/${e.userId}`} className="text-teal-700 hover:underline">
                  {e.userEmail ?? e.userId}
                </Link>
              ) : (
                "—"
              ),
            ],
            [
              "Request",
              e.requestId ? (
                <Link key="r" href={requestHref(e.requestId)} className="font-mono text-teal-700 hover:underline">
                  {e.requestId}
                </Link>
              ) : (
                "—"
              ),
            ],
            [
              "Error group",
              e.fingerprint ? (
                <Link key="g" href={`/admin/errors/${e.fingerprint}`} className="font-mono text-teal-700 hover:underline">
                  {e.fingerprint}
                </Link>
              ) : (
                "—"
              ),
            ],
            [
              "Digest",
              e.digest ? (
                <Link key="d" href={`/admin/logs?hours=2160&digest=${encodeURIComponent(e.digest)}`} className="font-mono text-teal-700 hover:underline">
                  {e.digest}
                </Link>
              ) : (
                "—"
              ),
            ],
            ["Release", e.release ?? "—"],
          ]}
        />
      </Card>
      {typeof stack === "string" && (
        <Card>
          <h2 className="mb-2 font-semibold">Stack trace</h2>
          <pre className="overflow-auto whitespace-pre-wrap break-all text-xs text-stone-700">{stack}</pre>
        </Card>
      )}
      <Card>
        <h2 className="mb-2 font-semibold">Details</h2>
        <Json value={Object.keys(details).length ? details : null} />
      </Card>
    </div>
  );
}
