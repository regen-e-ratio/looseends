import Link from "next/link";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { TABLES } from "@/lib/admin-data";
import { Card, PageHeader } from "@/components/ui";
import { requireAdmin } from "@/lib/admin";

export const dynamic = "force-dynamic";

export default async function AdminData() {
  await requireAdmin();
  const counts = await Promise.all(
    Object.values(TABLES).map(async (t) => (await db.select({ n: sql<number>`count(*)::int` }).from(t.table))[0].n),
  );
  return (
    <div>
      <PageHeader
        title="Database"
        description="Every table, row by row. Editable fields can be changed from a row's page; every change is recorded in the audit log. Encrypted contents and token hashes are never shown."
      />
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {Object.entries(TABLES).map(([name, t], i) => (
          <Link key={name} href={`/admin/data/${name}`} className="block transition hover:-translate-y-0.5">
            <Card className="h-full p-4 sm:p-4">
              <div className="flex items-baseline justify-between gap-2">
                <span className="font-semibold">{t.label}</span>
                <span className="tabular-nums text-stone-500">{counts[i]}</span>
              </div>
              <div className="mt-0.5 font-mono text-xs text-stone-400">{name}</div>
              <p className="mt-2 text-sm text-stone-600">{t.description}</p>
            </Card>
          </Link>
        ))}
      </div>
    </div>
  );
}
