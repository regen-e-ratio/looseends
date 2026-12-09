import type { ReactNode } from "react";
import type { ResultRow } from "@/lib/marketing";
import { formatMoney, pct, type Advice, type CampaignState } from "@/lib/marketing-rules";
import { Badge } from "../ui";
import { DataTable, Td } from "./table";

export function StateBadge({ state }: { state: CampaignState }) {
  return <Badge tone={state === "running" ? "green" : state === "planned" ? "amber" : "neutral"}>{state}</Badge>;
}

export function AdviceText({ advice }: { advice: Advice }) {
  const cls = { green: "text-emerald-700", amber: "text-amber-700", red: "font-medium text-red-700", neutral: "text-stone-500" }[advice.tone];
  return <span className={`text-xs ${cls}`}>{advice.text}</span>;
}

/** The funnel columns, shared by every breakdown. */
export const FUNNEL_HEAD = ["Spend", "Visits", "Sign-ups", "Visit → sign-up", "Finished setup", "Activated", "Subscribed", "Per sign-up", "Per activated", "What to do"];

export function FunnelCells({ r, currency }: { r: ResultRow; currency: string }) {
  return (
    <>
      <Td>{formatMoney(r.spendCents, currency)}</Td>
      <Td>{r.visits}</Td>
      <Td className="font-semibold">{r.signups}</Td>
      <Td>{pct(r.signups, r.visits)}</Td>
      <Td>{r.finishedSetup}</Td>
      <Td className="font-semibold">{r.activated}</Td>
      <Td>{r.subscribed}</Td>
      <Td>{formatMoney(r.costPerSignup, currency)}</Td>
      <Td className="font-semibold">{formatMoney(r.costPerActivated, currency)}</Td>
      <Td className="min-w-56">
        <AdviceText advice={r.advice} />
      </Td>
    </>
  );
}

export function FunnelTable({ first, rows, currency, label }: { first: string; rows: ResultRow[]; currency: string; label?: (r: ResultRow) => ReactNode }) {
  return (
    <DataTable head={[first, ...FUNNEL_HEAD]} empty={!rows.length}>
      {rows.map((r) => (
        <tr key={r.key}>
          <Td mono>{label ? label(r) : r.key || "(none)"}</Td>
          <FunnelCells r={r} currency={currency} />
        </tr>
      ))}
    </DataTable>
  );
}

export function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: ReactNode }) {
  return (
    <div className="rounded-xl border border-stone-200 bg-white p-4 shadow-sm">
      <div className="text-xs font-medium uppercase tracking-wide text-stone-500">{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums">{value}</div>
      {hint && <div className="mt-0.5 text-xs text-stone-500">{hint}</div>}
    </div>
  );
}
