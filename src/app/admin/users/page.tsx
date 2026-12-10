import Link from "next/link";
import { fmt, requireAdmin } from "@/lib/admin";
import { USER_FILTERS, searchUsers, type UserFilter } from "@/lib/admin-queries";
import { Alert, Input, PageHeader, Select, Badge } from "@/components/ui";
import { DataTable, Pager, SearchBar, Td, pageOf, str } from "@/components/admin/table";
import { BillingBadge, SwitchBadge } from "@/components/admin/badges";

export const dynamic = "force-dynamic";

const PAGE = 50;

export default async function AdminUsers({ searchParams }: PageProps<"/admin/users">) {
  await requireAdmin();
  const sp = await searchParams;
  const q = str(sp.q);
  const filter = str(sp.filter);
  const page = pageOf(sp.page);
  const f = filter && Object.hasOwn(USER_FILTERS, filter) ? (filter as UserFilter) : undefined;
  const { total, rows } = await searchUsers({ query: q, filter: f, limit: PAGE + 1, offset: (page - 1) * PAGE });

  return (
    <div>
      <PageHeader title="Users" description="Search by email, name, id, Paddle customer or subscription id, or a trusted contact's email." />
      {sp.deleted && <Alert tone="success" className="mb-4">The account was deleted.</Alert>}
      <SearchBar action="/admin/users">
        <Input name="q" defaultValue={q} placeholder="Search…" className="w-72" />
        <Select name="filter" defaultValue={filter ?? ""} className="w-60">
          <option value="">All users</option>
          {Object.entries(USER_FILTERS).map(([k, f]) => (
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
              <div className="flex flex-wrap gap-1">
                {u.suspendedAt && <Badge tone="red">Suspended</Badge>}
                <SwitchBadge user={u} />
              </div>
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
