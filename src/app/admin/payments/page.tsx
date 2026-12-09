import Link from "next/link";
import { and, desc, eq, notInArray, or, sql, type SQL } from "drizzle-orm";
import { db, schema } from "@/db";
import { fmt, requireAdmin } from "@/lib/admin";
import { checkoutSettings } from "@/lib/billing";
import { Alert, Input, PageHeader } from "@/components/ui";
import { DataTable, Pager, SearchBar, Td, pageOf, str } from "@/components/admin/table";

export const dynamic = "force-dynamic";

const { billingEvents, users } = schema;
const PAGE = 50;

export default async function AdminPayments({ searchParams }: PageProps<"/admin/payments">) {
  await requireAdmin();
  const sp = await searchParams;
  const q = str(sp.q);
  const problems = str(sp.problems);
  const page = pageOf(sp.page);
  const conds: SQL[] = [];
  if (q) conds.push(or(eq(billingEvents.subscriptionId, q), eq(billingEvents.customerId, q), eq(billingEvents.id, q), eq(billingEvents.eventType, q))!);
  if (problems) conds.push(notInArray(billingEvents.outcome, ["applied", "ignored"]));
  const where = conds.length ? and(...conds) : undefined;
  const [{ total }] = await db.select({ total: sql<number>`count(*)::int` }).from(billingEvents).where(where);
  const rows = await db
    .select({
      id: billingEvents.id,
      eventType: billingEvents.eventType,
      occurredAt: billingEvents.occurredAt,
      receivedAt: billingEvents.receivedAt,
      deliveries: billingEvents.deliveries,
      subscriptionId: billingEvents.subscriptionId,
      outcome: billingEvents.outcome,
      userId: billingEvents.userId,
      email: users.email,
    })
    .from(billingEvents)
    .leftJoin(users, eq(users.id, billingEvents.userId))
    .where(where)
    .orderBy(desc(billingEvents.receivedAt))
    .limit(PAGE + 1)
    .offset((page - 1) * PAGE);
  const env = checkoutSettings()?.environment;

  return (
    <div>
      <PageHeader
        title="Payments"
        description="Every verified webhook Paddle sent, and what the app did with it. Revenue, invoices and refunds live in Paddle's dashboard."
      />
      {!env && <Alert tone="warning" className="mb-4">Payments aren&apos;t set up yet (see SETUP.md step 7).</Alert>}
      {env && (
        <p className="mb-4 text-sm">
          <a href={`https://${env === "sandbox" ? "sandbox-" : ""}vendors.paddle.com`} target="_blank" rel="noreferrer" className="font-medium text-teal-700 hover:underline">
            Open Paddle&apos;s dashboard ({env}) ↗
          </a>
        </p>
      )}
      <SearchBar action="/admin/payments">
        <Input name="q" defaultValue={q} placeholder="sub_…, ctm_…, evt_… or event type" className="w-80" />
        <label className="flex items-center gap-2 py-2 text-sm">
          <input type="checkbox" name="problems" value="1" defaultChecked={!!problems} /> Only problems
        </label>
      </SearchBar>
      <DataTable head={["Received", "Event", "User", "Subscription", "Outcome", "Deliveries"]} empty={rows.length === 0}>
        {rows.slice(0, PAGE).map((e) => (
          <tr key={e.id} className="hover:bg-stone-50">
            <Td className="whitespace-nowrap">{fmt(e.receivedAt)}</Td>
            <Td>
              <Link href={`/admin/payments/${encodeURIComponent(e.id)}`} className="font-medium text-teal-700 hover:underline">
                {e.eventType}
              </Link>
            </Td>
            <Td>
              {e.userId ? (
                <Link href={`/admin/users/${e.userId}`} className="hover:underline">
                  {e.email ?? "(deleted user)"}
                </Link>
              ) : (
                "—"
              )}
            </Td>
            <Td mono>{e.subscriptionId ?? "—"}</Td>
            <Td className={e.outcome === "applied" || e.outcome === "ignored" ? "" : "text-red-700"}>{e.outcome}</Td>
            <Td className="tabular-nums">{e.deliveries}</Td>
          </tr>
        ))}
      </DataTable>
      <Pager base="/admin/payments" params={{ q, problems }} page={page} hasMore={rows.length > PAGE} total={total} />
    </div>
  );
}
