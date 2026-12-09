import Link from "next/link";
import type { ReactNode } from "react";
import { fmt } from "@/lib/admin";
import { Badge } from "../ui";
import { DataTable, Td } from "./table";

export function LevelBadge({ level }: { level: string }) {
  return <Badge tone={level === "error" ? "red" : level === "warn" ? "amber" : level === "info" ? "green" : "neutral"}>{level}</Badge>;
}

export function GroupStatusBadge({ status }: { status: string }) {
  return <Badge tone={status === "open" ? "red" : status === "resolved" ? "green" : "neutral"}>{status}</Badge>;
}

export const requestHref = (id: string) => `/admin/logs/request/${encodeURIComponent(id)}`;

export type EventListRow = {
  id: string;
  at: Date;
  level: string;
  source: string;
  name: string;
  message: string | null;
  route: string | null;
  status: number | null;
  durationMs: number | null;
  requestId: string | null;
  userId: string | null;
  userEmail: string | null;
};

/** The compact event list used by the logs page, the user page and the error pages. */
export function EventTable({ rows, empty, showUser = true }: { rows: EventListRow[]; empty?: ReactNode; showUser?: boolean }) {
  return (
    <DataTable head={["When", "Level", "Event", "Message", "Route", ...(showUser ? ["User"] : []), "Request"]} empty={rows.length === 0}>
      {rows.map((e) => (
        <tr key={e.id} className="hover:bg-stone-50">
          <Td className="whitespace-nowrap">
            <Link href={`/admin/logs/${e.id}`} className="text-teal-700 hover:underline">
              {fmt(e.at)}
            </Link>
          </Td>
          <Td>
            <LevelBadge level={e.level} />
          </Td>
          <Td mono>
            {e.name}
            <div className="text-stone-400">{e.source}</div>
          </Td>
          <Td className="max-w-md break-words">
            <span className="line-clamp-3">{e.message ?? "—"}</span>
          </Td>
          <Td mono className="max-w-48 break-all">
            {e.route ?? "—"}
            {(e.status != null || e.durationMs != null) && (
              <div className="text-stone-400">
                {e.status ?? ""} {e.durationMs != null ? `${e.durationMs} ms` : ""}
              </div>
            )}
          </Td>
          {showUser && (
            <Td>
              {e.userId ? (
                <Link href={`/admin/users/${e.userId}`} className="text-teal-700 hover:underline">
                  {e.userEmail ?? "user"}
                </Link>
              ) : (
                "—"
              )}
            </Td>
          )}
          <Td mono>
            {e.requestId ? (
              <Link href={requestHref(e.requestId)} className="text-teal-700 hover:underline" title={e.requestId}>
                {e.requestId.slice(-10)}
              </Link>
            ) : (
              "—"
            )}
          </Td>
        </tr>
      ))}
      {empty}
    </DataTable>
  );
}

export function Json({ value }: { value: unknown }) {
  if (value == null) return <span className="text-stone-400">—</span>;
  return <pre className="max-h-[32rem] overflow-auto whitespace-pre-wrap break-all rounded-lg bg-stone-50 p-3 text-xs text-stone-700">{JSON.stringify(value, null, 2)}</pre>;
}
