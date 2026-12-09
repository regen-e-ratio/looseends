import { sql } from "drizzle-orm";
import { db, schema } from "@/db";
import { handlePaddleEvent, webhookSecret } from "@/lib/billing";
import { verifyPaddleSignature } from "@/lib/billing-rules";
import { log, observed } from "@/lib/log";

export const dynamic = "force-dynamic";

/**
 * Paddle notification destination (Paddle → Developer tools → Notifications; see SETUP.md).
 * Subscribed events: subscription.* and transaction.completed. Any non-2xx answer makes Paddle retry.
 */
export const POST = observed("webhook", async (req: Request) => {
  const secret = webhookSecret();
  if (!secret) return Response.json({ error: "not configured" }, { status: 503 });
  // Verify against the exact bytes Paddle signed, before parsing anything.
  const raw = await req.text();
  const signature = req.headers.get("paddle-signature");
  if (!signature || !verifyPaddleSignature(raw, signature, secret)) {
    log({ level: "warn", source: "webhook", name: "webhook.bad_signature", message: signature ? "Signature didn't verify" : "No signature header", route: "/api/paddle/webhook" });
    return Response.json({ error: "invalid signature" }, { status: 401 });
  }
  let event: { event_id?: unknown; event_type?: unknown; occurred_at?: unknown; data?: unknown };
  try {
    event = JSON.parse(raw);
  } catch {
    return Response.json({ error: "invalid json" }, { status: 400 });
  }
  try {
    const { outcome, userId } = await handlePaddleEvent(event);
    await record(event, outcome, userId);
    if (outcome !== "applied" && outcome !== "ignored") {
      log({ level: "warn", source: "webhook", name: "webhook.unapplied", message: outcome, userId, details: { eventType: event.event_type, eventId: event.event_id } });
    }
  } catch (err) {
    await record(event, `error: ${err instanceof Error ? err.message : String(err)}`, null);
    log({ level: "error", source: "webhook", name: "webhook.failed", error: err, details: { eventType: event.event_type, eventId: event.event_id } });
    return Response.json({ error: "processing failed" }, { status: 500 }); // Paddle retries

  }
  return Response.json({ ok: true });
});

const str = (v: unknown) => (typeof v === "string" && v ? v : null);

/** Keeps every verified event for the back office (a retry of the same event updates its row). */
async function record(event: { event_id?: unknown; event_type?: unknown; occurred_at?: unknown; data?: unknown }, outcome: string, userId: string | null) {
  const id = str(event.event_id);
  if (!id) return;
  const data = (event.data && typeof event.data === "object" ? event.data : {}) as Record<string, unknown>;
  const type = str(event.event_type) ?? "unknown";
  const occurred = str(event.occurred_at);
  const occurredAt = occurred && !Number.isNaN(Date.parse(occurred)) ? new Date(occurred) : null;
  const values = {
    id,
    eventType: type,
    occurredAt,
    subscriptionId: type.startsWith("subscription.") ? str(data.id) : str(data.subscription_id),
    customerId: str(data.customer_id),
    userId,
    outcome: outcome.slice(0, 1000),
    payload: event,
  };
  try {
    await db
      .insert(schema.billingEvents)
      .values(values)
      .onConflictDoUpdate({
        target: schema.billingEvents.id,
        set: { outcome: values.outcome, userId, receivedAt: new Date(), deliveries: sql`${schema.billingEvents.deliveries} + 1` },
      });
  } catch (err) {
    console.error("billing event log failed", err);
  }
}
