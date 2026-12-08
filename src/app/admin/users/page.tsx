import Link from "next/link";
import { and, desc, eq, ilike, inArray, isNotNull, or, sql, type SQL } from "drizzle-orm";
import { db, schema } from "@/db";
import { fmt } from "@/lib/admin";
import { Alert, Input, PageHeader, Select } from "@/components/ui";
import { DataTable, Pager, SearchBar, Td, pageOf, str } from "@/components/admin/table";
import { BillingBadge, SwitchBadge } from "@/components/admin/badges";

export const dynamic = "force-dynamic";

const { users, recipients, items } = schema;
const PAGE = 50;

const FILTERS: Record<string, { label: string; where: SQL }> = {
  onboarded: { label: "Finished setup", where: isNotNull(users.onboardedAt) },
  not_onboarded: { label: "Still in setup", where: sql`${users.onboardedAt} is null` },
  members: { label: "Subscribers", where: inArray(users.billingStatus, ["active", "trialing", "past_due"]) },
  past_due: { label: "Payment failed", where: eq(users.billingStatus, "past_due") },
  ended: { label: "Subscription ended", where: inArray(users.billingStatus, ["canceled", "paused"]) },
  never_paid: { label: "Never subscribed", where: eq(users.billingStatus, "none") },
  switch_on: { label: "Switch on", where: eq(users.switchEnabled, true) },
  warning: { label: "Reminding / claim pending", where: and(eq(users.switchEnabled, true), eq(users.switchStatus, "warning"))! },
  triggered: { label: "Released", where: eq(users.switchStatus, "triggered") },
  ready_unpaid: {
    label: "Has contacts, switch off",
    where: and(eq(users.switchEnabled, false), sql`exists (select 1 from ${recipients} where ${recipients.userId} = ${users.id})`)!,
  },
};

export default async function AdminUsers({ searchParams }: PageProps<"/admin/users">) {
  const sp = await searchParams;
  const q = str(sp.q);
  const filter = str(sp.filter);
  const page = pageOf(sp.page);
  const conds: SQL[] = [];
  if (q) {
    const like = `%${q.replace(/[%_\\]/g, "\\$&")}%`;
    conds.push(
      or(
        ilike(users.email, like),
        ilike(users.name, like),
        sql`${users.id}::text = ${q.toLowerCase()}`,
        eq(users.billingCustomerId, q),
        eq(users.billingSubscriptionId, q),
        sql`exists (select 1 from ${recipients} where ${recipients.userId} = ${users.id} and ${recipients.email} ilike ${like})`,
      )!,
    );
  }
  if (filter && Object.hasOwn(FILTERS, filter)) conds.push(FILTERS[filter].where);
  const where = conds.length ? and(...conds) : undefined;

  const [{ total }] = await db.select({ total: sql<number>`count(*)::int` }).from(users).where(where);
  const rows = await db
    .select({
      user: users,
      contacts: sql<number>`(select count(*)::int from ${recipients} where ${recipients.userId} = ${users.id})`,
      items: sql<number>`(select count(*)::int from ${items} where ${items.userId} = ${users.id})`,
    })
    .from(users)
    .where(where)
    .orderBy(desc(users.createdAt))
    .limit(PAGE + 1)
    .offset((page - 1) * PAGE);

  return (
    <div>
      <PageHeader title="Users" description="Search by email, name, id, Paddle customer or subscription id, or a trusted contact's email." />
      {sp.deleted && <Alert tone="success" className="mb-4">The account was deleted.</Alert>}
      <SearchBar action="/admin/users">
        <Input name="q" defaultValue={q} placeholder="Search…" className="w-72" />
        <Select name="filter" defaultValue={filter ?? ""} className="w-60">
          <option value="">All users</option>
          {Object.entries(FILTERS).map(([k, f]) => (
            <option key={k} value={k}>
              {f.label}
            </option>
          ))}
        </Select>
      </SearchBar>
      <DataTable head={["Email", "Name", "Signed up", "Setup", "Items", "Contacts", "Switch", "Subscription"]} empty={rows.length === 0}>
        {rows.slice(0, PAGE).map(({ user: u, contacts, items }) => (
          <tr key={u.id} className="hover:bg-stone-50">
            <Td>
              <Link href={`/admin/users/${u.id}`} className="font-medium text-teal-700 hover:underline">
                {u.email}
              </Link>
            </Td>
            <Td>{u.name ?? "—"}</Td>
            <Td className="whitespace-nowrap">{fmt(u.createdAt)}</Td>
            <Td>{u.onboardedAt ? "done" : "in setup"}</Td>
            <Td className="tabular-nums">{items}</Td>
            <Td className="tabular-nums">{contacts}</Td>
            <Td>
              <SwitchBadge user={u} />
            </Td>
            <Td>
              <BillingBadge status={u.billingStatus} />
            </Td>
          </tr>
        ))}
      </DataTable>
      <Pager base="/admin/users" params={{ q, filter }} page={page} hasMore={rows.length > PAGE} total={total} />
    </div>
  );
}
