import Link from "next/link";
import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { columnsOf, display, inputValue, kindOf, tableConf } from "@/lib/admin-data";
import { adminDeleteRowAction } from "@/app/actions/admin";
import { Alert, Card } from "@/components/ui";
import { OpButton } from "@/components/admin/op-button";
import { RowEditor, type EditField } from "@/components/admin/row-editor";
import { requireAdmin } from "@/lib/admin";

export const dynamic = "force-dynamic";

export default async function AdminRow({ params }: PageProps<"/admin/data/[table]/[id]">) {
  await requireAdmin();
  const { table: name, id: rawId } = await params;
  const conf = tableConf(name);
  if (!conf || !conf.pk) notFound();
  const id = decodeURIComponent(rawId);
  const cols = columnsOf(conf);
  const byKey = Object.fromEntries(cols);
  let row: Record<string, unknown> | undefined;
  try {
    [row] = (await db.select().from(conf.table).where(eq(byKey[conf.pk], id)).limit(1)) as Record<string, unknown>[];
  } catch {
    notFound(); // e.g. not a valid uuid
  }
  if (!row) notFound();

  const fields: EditField[] = conf.editable.map((key) => {
    const col = byKey[key];
    return {
      key,
      column: col.name,
      kind: kindOf(col),
      nullable: !col.notNull,
      value: kindOf(col) === "bool" ? String(row[key]) : inputValue(row[key]),
      isNull: row[key] === null,
      options: conf.options?.[key],
    };
  });
  const userId = name === "users" ? String(row.id) : typeof row.userId === "string" ? row.userId : null;

  return (
    <div className="space-y-6">
      <div>
        <Link href={`/admin/data/${name}`} className="text-sm text-stone-500 hover:underline">
          ← {conf.label}
        </Link>
        <h1 className="mt-1 break-all font-mono text-lg font-semibold">{display(conf, conf.pk, id)}</h1>
        {userId && (
          <Link href={`/admin/users/${userId}`} className="text-sm font-medium text-teal-700 hover:underline">
            Open the user →
          </Link>
        )}
      </div>

      <Card>
        <h2 className="mb-3 text-lg font-semibold">Stored values</h2>
        <dl className="grid grid-cols-1 gap-x-6 gap-y-1.5 text-sm sm:grid-cols-[max-content_1fr]">
          {cols.map(([k, c]) => {
            const text = display(conf, k, row[k]);
            return (
              <div key={k} className="contents">
                <dt className="font-mono text-xs leading-6 text-stone-500">{c.name}</dt>
                <dd className={`min-w-0 break-all font-mono text-xs leading-6 ${text === "null" || text === "encrypted" ? "text-stone-400" : ""}`}>
                  {kindOf(c) === "json" && row[k] ? <pre className="whitespace-pre-wrap">{JSON.stringify(row[k], null, 2)}</pre> : text}
                </dd>
              </div>
            );
          })}
        </dl>
      </Card>

      {fields.length > 0 && (
        <Card>
          <h2 className="mb-1 text-lg font-semibold">Edit</h2>
          <p className="mb-4 text-sm text-stone-600">
            Changes are written straight to the database and recorded in the audit log. No emails are sent.
            {name === "users" && " For the release switch and the subscription, prefer the buttons on the user's page: they keep everything consistent. A webhook from Paddle overwrites the billing fields."}
            {name === "recipients" && " Changing the email makes the contact's claim link stop working."}
          </p>
          <RowEditor table={name} id={id} fields={fields} />
        </Card>
      )}

      {conf.deletable && (
        <Card>
          <h2 className="mb-2 text-lg font-semibold">Delete this row</h2>
          {name === "sessions" && <Alert className="mb-3">That browser will be signed out.</Alert>}
          <OpButton action={adminDeleteRowAction} fields={{ table: name, id }} variant="danger" confirm="Delete this row permanently?">
            Delete row
          </OpButton>
        </Card>
      )}
    </div>
  );
}
