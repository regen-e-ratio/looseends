import Link from "next/link";
import { desc, ilike, or, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import { fmt, requireAdmin } from "@/lib/admin";
import { Input, PageHeader } from "@/components/ui";
import { DataTable, Pager, SearchBar, Td, pageOf, str } from "@/components/admin/table";

export const dynamic = "force-dynamic";

const { adminAudit } = schema;
const PAGE = 50;

export default async function AdminAuditPage({ searchParams }: PageProps<"/admin/audit">) {
  await requireAdmin();
  const sp = await searchParams;
  const q = str(sp.q);
  const page = pageOf(sp.page);
  const like = q ? `%${q.replace(/[%_\\]/g, "\\$&")}%` : null;
  const where = like ? or(ilike(adminAudit.action, like), ilike(adminAudit.targetEmail, like), ilike(adminAudit.adminEmail, like)) : undefined;
  const [{ total }] = await db.select({ total: sql<number>`count(*)::int` }).from(adminAudit).where(where);
  const rows = await db
    .select()
    .from(adminAudit)
    .where(where)
    .orderBy(desc(adminAudit.at))
    .limit(PAGE + 1)
    .offset((page - 1) * PAGE);
  return (
    <div>
      <PageHeader title="Audit log" description="Every change made in the back office: who, when, to which account, and what changed." />
      <SearchBar action="/admin/audit">
        <Input name="q" defaultValue={q} placeholder="Action, user or admin email…" className="w-80" />
      </SearchBar>
      <DataTable head={["When", "Admin", "Action", "Account", "Details"]} empty={rows.length === 0}>
        {rows.slice(0, PAGE).map((a) => (
          <tr key={a.id}>
            <Td className="whitespace-nowrap">{fmt(a.at)}</Td>
            <Td>{a.adminEmail}</Td>
            <Td mono>{a.action}</Td>
            <Td>
              {a.targetUserId ? (
                <Link href={`/admin/users/${a.targetUserId}`} className="text-teal-700 hover:underline">
                  {a.targetEmail ?? a.targetUserId}
                </Link>
              ) : (
                "—"
              )}
            </Td>
            <Td>{a.details != null && <pre className="max-w-xl whitespace-pre-wrap break-all text-xs text-stone-600">{JSON.stringify(a.details, null, 1)}</pre>}</Td>
          </tr>
        ))}
      </DataTable>
      <Pager base="/admin/audit" params={{ q }} page={page} hasMore={rows.length > PAGE} total={total} />
    </div>
  );
}
