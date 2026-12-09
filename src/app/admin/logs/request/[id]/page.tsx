import Link from "next/link";
import { notFound } from "next/navigation";
import { requestTrace } from "@/lib/log-queries";
import { PageHeader } from "@/components/ui";
import { EventTable } from "@/components/admin/events";
import { requireAdmin } from "@/lib/admin";

export const dynamic = "force-dynamic";

export default async function AdminRequestTrace({ params }: PageProps<"/admin/logs/request/[id]">) {
  await requireAdmin();
  const id = decodeURIComponent((await params).id);
  if (id.length > 200) notFound();
  const { events, related } = await requestTrace(id);
  return (
    <div className="space-y-6">
      <div>
        <Link href="/admin/logs" className="text-sm text-stone-500 hover:underline">
          ← Logs
        </Link>
        <PageHeader title="One request" description={<span className="font-mono">{id}</span>} />
      </div>
      <EventTable rows={events} />
      {related.length > 0 && (
        <div>
          <h2 className="mb-2 font-semibold">What the visitor&apos;s browser reported (same error digest)</h2>
          <EventTable rows={related} />
        </div>
      )}
    </div>
  );
}
