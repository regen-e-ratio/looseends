import Link from "next/link";
import { and, desc, eq, ilike, sql, type SQL } from "drizzle-orm";
import { db, schema } from "@/db";
import { fmt, requireAdmin } from "@/lib/admin";
import { EMAIL_KINDS } from "@/lib/admin-queries";
import { Input, PageHeader, Select } from "@/components/ui";
import { DataTable, Pager, SearchBar, Td, pageOf, str } from "@/components/admin/table";
import { EmailStatusBadge } from "@/components/admin/badges";

export const dynamic = "force-dynamic";

const { emailLog, users } = schema;
const PAGE = 50;
const KINDS: readonly string[] = EMAIL_KINDS;

export default async function AdminEmails({ searchParams }: PageProps<"/admin/emails">) {
  await requireAdmin();
  const sp = await searchParams;
  const q = str(sp.q);
  const kind = str(sp.kind);
  const status = str(sp.status);
  const page = pageOf(sp.page);
  const conds: SQL[] = [];
  if (q) conds.push(ilike(emailLog.to, `%${q.replace(/[%_\\]/g, "\\$&")}%`));
  if (kind && KINDS.includes(kind)) conds.push(eq(emailLog.kind, kind));
  if (status && ["sent", "failed", "logged"].includes(status)) conds.push(eq(emailLog.status, status as "sent"));
  const where = conds.length ? and(...conds) : undefined;
  const [{ total }] = await db.select({ total: sql<number>`count(*)::int` }).from(emailLog).where(where);
  const rows = await db
    .select({
      id: emailLog.id,
      createdAt: emailLog.createdAt,
      to: emailLog.to,
      kind: emailLog.kind,
      subject: emailLog.subject,
      status: emailLog.status,
      userId: users.id,
    })
    .from(emailLog)
    .leftJoin(users, eq(users.email, emailLog.to))
    .where(where)
    .orderBy(desc(emailLog.createdAt))
    .limit(PAGE + 1)
    .offset((page - 1) * PAGE);

  return (
    <div>
      <PageHeader
        title="Emails"
        description="Every email the app sent in the last 180 days. Sign-in, check-in, claim and access links are redacted in the stored copies."
      />
      <SearchBar action="/admin/emails">
        <Input name="q" defaultValue={q} placeholder="Recipient address…" className="w-72" />
        <Select name="kind" defaultValue={kind ?? ""} className="w-48">
          <option value="">All kinds</option>
          {KINDS.map((k) => (
            <option key={k}>{k}</option>
          ))}
        </Select>
        <Select name="status" defaultValue={status ?? ""} className="w-36">
          <option value="">Any status</option>
          <option>sent</option>
          <option>failed</option>
          <option>logged</option>
        </Select>
      </SearchBar>
      <DataTable head={["When", "To", "Kind", "Subject", "Status"]} empty={rows.length === 0}>
        {rows.slice(0, PAGE).map((m) => (
          <tr key={m.id} className="hover:bg-stone-50">
            <Td className="whitespace-nowrap">{fmt(m.createdAt)}</Td>
            <Td>
              {m.userId ? (
                <Link href={`/admin/users/${m.userId}`} className="hover:underline">
                  {m.to}
                </Link>
              ) : (
                m.to
              )}
            </Td>
            <Td>{m.kind}</Td>
            <Td>
              <Link href={`/admin/emails/${m.id}`} className="font-medium text-teal-700 hover:underline">
                {m.subject}
              </Link>
            </Td>
            <Td>
              <EmailStatusBadge status={m.status} />
            </Td>
          </tr>
        ))}
      </DataTable>
      <Pager base="/admin/emails" params={{ q, kind, status }} page={page} hasMore={rows.length > PAGE} total={total} />
    </div>
  );
}
