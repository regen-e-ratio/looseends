import Link from "next/link";
import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { fmt, requireAdmin } from "@/lib/admin";
import { Card } from "@/components/ui";
import { Dl } from "@/components/admin/table";

export const dynamic = "force-dynamic";

export default async function AdminPaymentEvent({ params }: PageProps<"/admin/payments/[id]">) {
  await requireAdmin();
  const id = decodeURIComponent((await params).id);
  const e = await db.query.billingEvents.findFirst({ where: eq(schema.billingEvents.id, id) });
  if (!e) notFound();
  const user = e.userId ? await db.query.users.findFirst({ columns: { id: true, email: true }, where: eq(schema.users.id, e.userId) }) : null;
  return (
    <div className="space-y-6">
      <div>
        <Link href="/admin/payments" className="text-sm text-stone-500 hover:underline">
          ← Payments
        </Link>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">{e.eventType}</h1>
      </div>
      <Card>
        <Dl
          rows={[
            ["Event id", <span key="i" className="font-mono text-xs">{e.id}</span>],
            ["Happened", fmt(e.occurredAt)],
            ["Received", `${fmt(e.receivedAt)}${e.deliveries > 1 ? ` (delivered ${e.deliveries} times)` : ""}`],
            ["Outcome", e.outcome],
            [
              "User",
              user ? (
                <Link key="u" href={`/admin/users/${user.id}`} className="text-teal-700 hover:underline">
                  {user.email}
                </Link>
              ) : (
                (e.userId ?? "—")
              ),
            ],
            ["Subscription", e.subscriptionId ?? "—"],
            ["Customer", e.customerId ?? "—"],
          ]}
        />
      </Card>
      <Card>
        <div className="mb-2 text-sm font-medium">Payload, as Paddle sent it</div>
        <pre className="max-h-[700px] overflow-auto rounded-lg bg-stone-900 p-4 text-xs text-stone-100">{JSON.stringify(e.payload, null, 2)}</pre>
      </Card>
    </div>
  );
}
