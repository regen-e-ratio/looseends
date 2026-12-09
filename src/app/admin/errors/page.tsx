import Link from "next/link";
import { fmt, requireAdmin } from "@/lib/admin";
import { GROUP_STATUSES, SOURCES, listErrorGroups } from "@/lib/log-queries";
import type { EventSource } from "@/db/schema";
import { Input, PageHeader, Select } from "@/components/ui";
import { DataTable, Pager, SearchBar, Td, pageOf, str } from "@/components/admin/table";
import { GroupStatusBadge } from "@/components/admin/events";

export const dynamic = "force-dynamic";

const PAGE = 50;

export default async function AdminErrors({ searchParams }: PageProps<"/admin/errors">) {
  await requireAdmin();
  const sp = await searchParams;
  const q = str(sp.q);
  const statusParam = str(sp.status) ?? "open";
  const status = statusParam === "all" || GROUP_STATUSES.includes(statusParam as "open") ? (statusParam as "open" | "all") : "open";
  const source = str(sp.source);
  const sort = str(sp.sort) === "count" ? "count" : "recent";
  const page = pageOf(sp.page);
  const { total, rows } = await listErrorGroups({
    status,
    source: SOURCES.includes(source as EventSource) ? (source as EventSource) : undefined,
    query: q,
    sort,
    limit: PAGE + 1,
    offset: (page - 1) * PAGE,
  });
  return (
    <div>
      <PageHeader
        title="Errors"
        description="Each distinct error once, with how often it happens. A new one, or a resolved one that comes back, emails the admins (at most once an hour). Mute errors you've decided to live with."
      />
      <SearchBar action="/admin/errors">
        <Input name="q" defaultValue={q} placeholder="Message, event or route…" className="w-72" />
        <Select name="status" defaultValue={status} className="w-36">
          {[...GROUP_STATUSES, "all"].map((s) => (
            <option key={s}>{s}</option>
          ))}
        </Select>
        <Select name="source" defaultValue={source ?? ""} className="w-36">
          <option value="">Any source</option>
          {SOURCES.map((s) => (
            <option key={s}>{s}</option>
          ))}
        </Select>
        <Select name="sort" defaultValue={sort} className="w-44">
          <option value="recent">Most recent first</option>
          <option value="count">Most frequent first</option>
        </Select>
      </SearchBar>
      <DataTable head={["Error", "Source", "Count", "Last 24 h", "First seen", "Last seen", "Release", "Status"]} empty={rows.length === 0}>
        {rows.slice(0, PAGE).map((g) => (
          <tr key={g.fingerprint} className="hover:bg-stone-50">
            <Td className="max-w-lg">
              <Link href={`/admin/errors/${g.fingerprint}`} className="font-mono text-xs text-teal-700 hover:underline">
                {g.name}
              </Link>
              <div className="line-clamp-2 break-words text-stone-700">{g.message ?? "—"}</div>
              {g.route && <div className="font-mono text-xs text-stone-400">{g.route}</div>}
            </Td>
            <Td>{g.source}</Td>
            <Td>{g.count}</Td>
            <Td className={g.last24h ? "font-semibold text-red-700" : "text-stone-400"}>{g.last24h}</Td>
            <Td className="whitespace-nowrap">{fmt(g.firstSeen)}</Td>
            <Td className="whitespace-nowrap">{fmt(g.lastSeen)}</Td>
            <Td mono>{g.lastRelease ?? "—"}</Td>
            <Td>
              <GroupStatusBadge status={g.status} />
            </Td>
          </tr>
        ))}
      </DataTable>
      <Pager base="/admin/errors" params={{ q, status, source, sort }} page={page} hasMore={rows.length > PAGE} total={total} />
    </div>
  );
}
