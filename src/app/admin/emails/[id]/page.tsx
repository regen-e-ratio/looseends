import Link from "next/link";
import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { fmt, requireAdmin } from "@/lib/admin";
import { decryptNullable } from "@/lib/crypto";
import { resendDeliveryStatus } from "@/lib/email";
import { Card } from "@/components/ui";
import { Dl } from "@/components/admin/table";
import { EmailStatusBadge } from "@/components/admin/badges";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function AdminEmail({ params }: PageProps<"/admin/emails/[id]">) {
  await requireAdmin();
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const m = await db.query.emailLog.findFirst({ where: eq(schema.emailLog.id, id) });
  if (!m) notFound();
  // Who the address belongs to: a user, or a trusted contact of a user.
  const owner =
    (await db.query.users.findFirst({ columns: { id: true, email: true }, where: eq(schema.users.email, m.to) })) ??
    (await db
      .select({ id: schema.users.id, email: schema.users.email })
      .from(schema.recipients)
      .innerJoin(schema.users, eq(schema.users.id, schema.recipients.userId))
      .where(eq(schema.recipients.email, m.to))
      .limit(1)
      .then((r) => r[0]));
  const delivery = m.provider === "resend" && m.providerId ? await resendDeliveryStatus(m.providerId) : null;
  const html = decryptNullable(m.html);
  const text = decryptNullable(m.text);

  return (
    <div className="space-y-6">
      <div>
        <Link href="/admin/emails" className="text-sm text-stone-500 hover:underline">
          ← Emails
        </Link>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">{m.subject}</h1>
      </div>
      <Card>
        <Dl
          rows={[
            ["To", m.to],
            [
              "Account",
              owner ? (
                <Link key="o" href={`/admin/users/${owner.id}`} className="text-teal-700 hover:underline">
                  {owner.email === m.to ? owner.email : `${owner.email} (the recipient is their trusted contact)`}
                </Link>
              ) : (
                "no account with this address"
              ),
            ],
            ["Sent", fmt(m.createdAt)],
            ["Kind", m.kind],
            ["Status", <EmailStatusBadge key="s" status={m.status} />],
            ["Provider", `${m.provider}${m.providerId ? ` · ${m.providerId}` : ""}`],
            ...(delivery ? ([["Delivery (Resend, live)", delivery]] as [string, string][]) : []),
            ...(m.error ? ([["Error", <span key="e" className="text-red-700">{m.error}</span>]] as [string, React.ReactNode][]) : []),
          ]}
        />
      </Card>
      {html && (
        <div className="overflow-hidden rounded-xl border border-stone-200 bg-white shadow-sm">
          <div className="border-b border-stone-200 px-5 py-3 text-sm font-medium">Message</div>
          {/* Sandboxed: the stored HTML can't run scripts or navigate this page. */}
          <iframe title="Email" sandbox="" srcDoc={html} className="block h-[640px] w-full bg-stone-100" />
        </div>
      )}
      {text && (
        <Card>
          <div className="mb-2 text-sm font-medium">Plain-text version</div>
          <pre className="whitespace-pre-wrap break-words text-sm text-stone-700">{text}</pre>
        </Card>
      )}
    </div>
  );
}
