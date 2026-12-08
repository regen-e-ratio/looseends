import Link from "next/link";
import type { ReactNode } from "react";
import { cx } from "../ui";

/** A compact data table for the back office. Scrolls sideways on small screens. */
export function DataTable({ head, children, empty }: { head: ReactNode[]; children: ReactNode; empty?: boolean }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-stone-200 bg-white shadow-sm">
      <table className="w-full text-left text-sm">
        <thead className="border-b border-stone-200 bg-stone-50 text-xs uppercase tracking-wide text-stone-500">
          <tr>
            {head.map((h, i) => (
              <th key={i} className="whitespace-nowrap px-3 py-2 font-medium">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-stone-100">
          {empty ? (
            <tr>
              <td colSpan={head.length} className="px-3 py-6 text-center text-stone-500">
                Nothing here.
              </td>
            </tr>
          ) : (
            children
          )}
        </tbody>
      </table>
    </div>
  );
}

export function Td({ children, className, mono }: { children: ReactNode; className?: string; mono?: boolean }) {
  return <td className={cx("px-3 py-2 align-top", mono && "font-mono text-xs", className)}>{children}</td>;
}

/** Previous / next page links that keep the other query parameters. */
export function Pager({ base, params, page, hasMore, total }: { base: string; params: Record<string, string | undefined>; page: number; hasMore: boolean; total?: number }) {
  const href = (p: number) => {
    const q = new URLSearchParams(Object.entries({ ...params, page: p > 1 ? String(p) : undefined }).filter(([, v]) => v) as [string, string][]);
    const s = q.toString();
    return s ? `${base}?${s}` : base;
  };
  return (
    <div className="mt-3 flex items-center gap-3 text-sm text-stone-600">
      {page > 1 && (
        <Link href={href(page - 1)} className="font-medium text-teal-700 hover:underline">
          ← Previous
        </Link>
      )}
      <span>
        Page {page}
        {total !== undefined && ` · ${total} total`}
      </span>
      {hasMore && (
        <Link href={href(page + 1)} className="font-medium text-teal-700 hover:underline">
          Next →
        </Link>
      )}
    </div>
  );
}

/** A labelled value in a definition grid. */
export function Dl({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-1 gap-x-6 gap-y-2 text-sm sm:grid-cols-[max-content_1fr]">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-stone-500">{k}</dt>
          <dd className="min-w-0 break-words font-medium text-stone-900">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

export function SearchBar({ action, children }: { action: string; children: ReactNode }) {
  return (
    <form action={action} className="mb-4 flex flex-wrap items-end gap-2">
      {children}
      <button className="rounded-lg bg-teal-700 px-4 py-2 text-sm font-medium text-white hover:bg-teal-800">Search</button>
    </form>
  );
}

export const pageOf = (v: string | string[] | undefined) => Math.max(1, Math.min(10_000, Number(Array.isArray(v) ? v[0] : v) || 1));
export const str = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;
