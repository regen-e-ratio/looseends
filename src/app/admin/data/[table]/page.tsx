import Link from "next/link";
import { notFound } from "next/navigation";
import { and, desc, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { columnsOf, display, tableConf } from "@/lib/admin-data";
import { Alert, Input, PageHeader, Select } from "@/components/ui";
import { DataTable, Pager, SearchBar, Td, pageOf, str } from "@/components/admin/table";
import { requireAdmin } from "@/lib/admin";

export const dynamic = "force-dynamic";

const PAGE = 50;

export default async function AdminTable({ params, searchParams }: PageProps<"/admin/data/[table]">) {
  await requireAdmin();
  const { table: name } = await params;
  const conf = tableConf(name);
  if (!conf) notFound();
  const sp = await searchParams;
  const q = str(sp.q);
  const colKey = str(sp.col);
  const val = str(sp.val);
  const page = pageOf(sp.page);
  const cols = columnsOf(conf);
  const byKey = Object.fromEntries(cols);

  const conds: SQL[] = [];
  // Search anywhere in the row (its text form), or one column for an exact value.
  if (q) conds.push(sql`${conf.table}::text ilike ${`%${q.replace(/[%_\\]/g, "\\$&")}%`}`);
  if (colKey && val !== undefined && Object.hasOwn(byKey, colKey)) conds.push(sql`${byKey[colKey]}::text = ${val}`);
  const where = conds.length ? and(...conds) : undefined;
  const [{ total }] = await db.select({ total: sql<number>`count(*)::int` }).from(conf.table).where(where);
  const rows = (await db
    .select()
    .from(conf.table)
    .where(where)
    .orderBy(desc(byKey[conf.orderBy]))
    .limit(PAGE + 1)
    .offset((page - 1) * PAGE)) as Record<string, unknown>[];

  return (
    <div>
      <Link href="/admin/data" className="text-sm text-stone-500 hover:underline">
        ← Database
      </Link>
      <PageHeader title={conf.label} description={<>{conf.description} <span className="font-mono text-xs">({name})</span></>} />
      {sp.deleted && <Alert tone="success" className="mb-4">Row deleted.</Alert>}
      <SearchBar action={`/admin/data/${name}`}>
        <Input name="q" defaultValue={q} placeholder="Search anywhere in the row…" className="w-72" />
        <Select name="col" defaultValue={colKey ?? ""} className="w-48">
          <option value="">— column —</option>
          {cols.map(([k, c]) => (
            <option key={k} value={k}>
              {c.name}
            </option>
          ))}
        </Select>
        <Input name="val" defaultValue={val} placeholder="equals…" className="w-56" />
      </SearchBar>
      <DataTable head={cols.map(([, c]) => c.name)} empty={rows.length === 0}>
        {rows.slice(0, PAGE).map((r, i) => {
          const pk = conf.pk ? String(r[conf.pk]) : null;
          return (
            <tr key={pk ?? i} className="hover:bg-stone-50">
              {cols.map(([k], j) => {
                const text = display(conf, k, r[k]);
                const short = text.length > 60 ? `${text.slice(0, 60)}…` : text;
                return (
                  <Td key={k} mono className={text === "null" ? "text-stone-400" : "whitespace-nowrap"}>
                    {j === 0 && pk ? (
                      <Link href={`/admin/data/${name}/${encodeURIComponent(pk)}`} className="text-teal-700 hover:underline">
                        {short}
                      </Link>
                    ) : k === "userId" && typeof r[k] === "string" ? (
                      <Link href={`/admin/users/${r[k]}`} className="text-teal-700 hover:underline">
                        {short}
                      </Link>
                    ) : (
                      short
                    )}
                  </Td>
                );
              })}
            </tr>
          );
        })}
      </DataTable>
      <Pager base={`/admin/data/${name}`} params={{ q, col: colKey, val }} page={page} hasMore={rows.length > PAGE} total={total} />
    </div>
  );
}
