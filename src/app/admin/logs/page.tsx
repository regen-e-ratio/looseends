import Link from "next/link";
import { findUser } from "@/lib/admin-queries";
import { LEVELS, SOURCES, listEvents, type EventFilters } from "@/lib/log-queries";
import type { EventLevel, EventSource } from "@/db/schema";
import { Alert, Input, PageHeader, Select } from "@/components/ui";
import { Pager, SearchBar, pageOf, str } from "@/components/admin/table";
import { EventTable } from "@/components/admin/events";
import { requireAdmin } from "@/lib/admin";

export const dynamic = "force-dynamic";

const PAGE = 50;
const PERIODS = { "1": "Last hour", "24": "Last 24 hours", "168": "Last 7 days", "336": "Last 14 days", "2160": "Last 90 days" } as const;

export default async function AdminLogs({ searchParams }: PageProps<"/admin/logs">) {
  await requireAdmin();
  const sp = await searchParams;
  const level = str(sp.level);
  const source = str(sp.source);
  const name = str(sp.name);
  const q = str(sp.q);
  const user = str(sp.user);
  const digest = str(sp.digest);
  const hours = str(sp.hours) ?? "168";
  const page = pageOf(sp.page);

  const filters: EventFilters = {
    minLevel: LEVELS.includes(level as EventLevel) ? (level as EventLevel) : undefined,
    source: SOURCES.includes(source as EventSource) ? (source as EventSource) : undefined,
    name,
    query: q,
    digest,
    sinceHours: Object.hasOwn(PERIODS, hours) ? Number(hours) : undefined,
  };
  const u = user ? await findUser(user) : null;
  if (user && u) filters.userId = u.id;
  const { total, rows } = user && !u ? { total: 0, rows: [] } : await listEvents({ ...filters, limit: PAGE + 1, offset: (page - 1) * PAGE });

  return (
    <div>
      <PageHeader
        title="Logs"
        description={
          <>
            Errors, warnings and notable events from the server, the daily job, webhooks, emails and browsers. Kept 14 days (errors 90). Browser
            reports are sent by visitors&apos; browsers: treat their text as untrusted. Grouped errors are on the <Link href="/admin/errors" className="text-teal-700 hover:underline">Errors</Link> page.
          </>
        }
      />
      <SearchBar action="/admin/logs">
        <Input name="q" defaultValue={q} placeholder="Message or route…" className="w-60" />
        <Input name="name" defaultValue={name} placeholder="Event (e.g. cron.run, email.)" className="w-56" />
        <Input name="user" defaultValue={user} placeholder="User email or id" className="w-56" />
        <Select name="level" defaultValue={level ?? ""} className="w-40">
          <option value="">Any level</option>
          {LEVELS.map((l) => (
            <option key={l} value={l}>
              {l} and above
            </option>
          ))}
        </Select>
        <Select name="source" defaultValue={source ?? ""} className="w-36">
          <option value="">Any source</option>
          {SOURCES.map((s) => (
            <option key={s}>{s}</option>
          ))}
        </Select>
        <Select name="hours" defaultValue={hours} className="w-40">
          {Object.entries(PERIODS).map(([v, label]) => (
            <option key={v} value={v}>
              {label}
            </option>
          ))}
        </Select>
      </SearchBar>
      {digest && (
        <Alert tone="info" className="mb-4">
          Showing events with error digest <code>{digest}</code>: the server error and the error page the visitor saw. <Link href="/admin/logs" className="underline">Clear</Link>
        </Alert>
      )}
      {user && !u && <Alert tone="warning" className="mb-4">No user {user}.</Alert>}
      <EventTable rows={rows.slice(0, PAGE)} />
      <Pager base="/admin/logs" params={{ q, name, user, level, source, hours, digest }} page={page} hasMore={rows.length > PAGE} total={total} />
    </div>
  );
}
