// Fake versions of the outside services the app talks to, for the end-to-end suite. One small HTTP server:
//
//   /resend/...      Resend's email API (send, delivery status)
//   /paddle/...      Paddle's API (subscriptions, transactions, cancel, portal) plus the checkout the fake
//                    Paddle.js calls; sends signed webhooks back to the app like Paddle does
//   /whatsapp/...    Meta's WhatsApp Cloud API (template messages with sign-in codes)
//   /control/...     what the tests use: read the inboxes, make a service fail, change a subscription
//
// Everything is kept in memory and keyed by recipient, phone or user, so tests running in parallel don't see
// each other's messages. Faults are scoped the same way (a fault for one address doesn't affect other tests).
import http from "node:http";
import { createHmac, randomBytes } from "node:crypto";

const id = (prefix) => `${prefix}_${randomBytes(10).toString("hex")}`;
const now = () => new Date().toISOString();
const yearFrom = (iso) => {
  const d = new Date(iso);
  d.setUTCFullYear(d.getUTCFullYear() + 1);
  return d.toISOString();
};

export async function startFakes({ port, appUrl, resendKey, paddleKey, paddleWebhookSecret, whatsappToken, priceId }) {
  const emails = []; // { id, to, from, subject, html, text, replyTo, at }
  const messages = []; // { id, to, code, template, at }
  const webhooks = []; // { event, status, at }
  const customers = new Map(); // id -> { id, email }
  const subscriptions = new Map(); // id -> Paddle subscription entity
  const transactions = new Map(); // id -> Paddle transaction entity
  let faults = []; // { service, match, status, remaining, delayMs, body }

  /** The fault for this request, if a test set one up. Counts down and expires. */
  function fault(service, ...keys) {
    const f = faults.find((x) => x.service === service && (!x.match || keys.some((k) => k && String(k).includes(x.match))));
    if (!f) return null;
    if (f.remaining !== null && --f.remaining <= 0) faults = faults.filter((x) => x !== f);
    return f;
  }

  async function sendWebhook(type, data) {
    const event = { event_id: id("evt"), event_type: type, occurred_at: now(), notification_id: id("ntf"), data };
    const body = JSON.stringify(event);
    const ts = Math.floor(Date.now() / 1000);
    const h1 = createHmac("sha256", paddleWebhookSecret).update(`${ts}:${body}`).digest("hex");
    let status = 0;
    // Paddle retries failed deliveries; so do we, a few times, quickly.
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const res = await fetch(`${appUrl}/api/paddle/webhook`, {
          method: "POST",
          headers: { "content-type": "application/json", "paddle-signature": `ts=${ts};h1=${h1}` },
          body,
        });
        status = res.status;
        if (res.ok) break;
      } catch {
        status = -1;
      }
      await new Promise((r) => setTimeout(r, 300 * (attempt + 1)));
    }
    webhooks.push({ event, status, at: now() });
    return { event, status };
  }

  /** Creates what a successful checkout creates at Paddle: customer, subscription and completed transaction. */
  function checkout({ email, customData, priceId: price = priceId }) {
    let customer = [...customers.values()].find((c) => c.email === email);
    if (!customer) {
      customer = { id: id("ctm"), email };
      customers.set(customer.id, customer);
    }
    const startedAt = now();
    const sub = {
      id: id("sub"),
      status: "active",
      customer_id: customer.id,
      created_at: startedAt,
      updated_at: startedAt,
      started_at: startedAt,
      current_billing_period: { starts_at: startedAt, ends_at: yearFrom(startedAt) },
      scheduled_change: null,
      custom_data: customData ?? null,
      items: [{ price: { id: price }, quantity: 1 }],
    };
    subscriptions.set(sub.id, sub);
    const txn = {
      id: id("txn"),
      status: "completed",
      customer_id: customer.id,
      subscription_id: sub.id,
      custom_data: customData ?? null,
      created_at: startedAt,
    };
    transactions.set(txn.id, txn);
    return { customer, sub, txn };
  }

  /** Changes a subscription the way Paddle would (renewal failed, cancelled in the portal…) and notifies the app. */
  async function changeSubscription(subId, change) {
    const sub = subscriptions.get(subId);
    if (!sub) return null;
    const updated = { ...sub, updated_at: now() };
    if (change.status) updated.status = change.status;
    if (change.cancelAtPeriodEnd) {
      updated.scheduled_change = { action: "cancel", effective_at: sub.current_billing_period.ends_at, resume_at: null };
    }
    if (change.resume) updated.scheduled_change = null;
    if (change.periodEndsAt) updated.current_billing_period = { ...sub.current_billing_period, ends_at: change.periodEndsAt };
    if (updated.status === "canceled") updated.scheduled_change = null;
    subscriptions.set(subId, updated);
    if (change.webhook !== false) {
      const type = updated.status === "canceled" ? "subscription.canceled" : updated.status === "past_due" ? "subscription.past_due" : "subscription.updated";
      await sendWebhook(type, updated);
    }
    return updated;
  }

  const routes = [
    // ---------- Resend ----------
    ["POST", /^\/resend\/emails$/, async ({ req, body }) => {
      if (req.headers.authorization !== `Bearer ${resendKey}`) return [401, { name: "validation_error", message: "API key is invalid" }];
      const f = fault("resend", body?.to?.[0]);
      if (f) {
        if (f.delayMs) await new Promise((r) => setTimeout(r, f.delayMs));
        if (f.status) return [f.status, f.body ?? { name: "application_error", message: "Fake Resend failure" }];
      }
      const email = {
        id: randomBytes(16).toString("hex"),
        to: String(body.to?.[0] ?? "").toLowerCase(),
        from: body.from,
        subject: body.subject,
        html: body.html,
        text: body.text,
        replyTo: body.reply_to ?? null,
        at: now(),
      };
      emails.push(email);
      return [200, { id: email.id }];
    }],
    ["GET", /^\/resend\/emails\/([^/]+)$/, ({ match }) => {
      const email = emails.find((e) => e.id === match[1]);
      return email ? [200, { object: "email", id: email.id, last_event: "delivered" }] : [404, { name: "not_found" }];
    }],

    // ---------- WhatsApp Cloud API ----------
    ["POST", /^\/whatsapp\/v[\d.]+\/([^/]+)\/messages$/, ({ req, body }) => {
      if (req.headers.authorization !== `Bearer ${whatsappToken}`) return [401, { error: { message: "Invalid OAuth access token", code: 190 } }];
      const to = `+${body?.to ?? ""}`;
      const f = fault("whatsapp", to);
      if (f?.status) return [f.status, f.body ?? { error: { message: "Fake WhatsApp failure", code: 131000 } }];
      const code = body?.template?.components?.[0]?.parameters?.[0]?.text;
      const msg = { id: id("wamid"), to, code, template: body?.template?.name, at: now() };
      messages.push(msg);
      return [200, { messaging_product: "whatsapp", contacts: [{ input: body.to, wa_id: body.to }], messages: [{ id: msg.id }] }];
    }],

    // ---------- Paddle API ----------
    ["GET", /^\/paddle\/subscriptions\/([^/]+)$/, ({ match }) => {
      if (fault("paddle", match[1], subscriptions.get(match[1])?.custom_data?.userId)?.status) return [503, paddleError("internal_error")];
      const sub = subscriptions.get(match[1]);
      return sub ? [200, { data: sub }] : [404, paddleError("not_found")];
    }],
    ["GET", /^\/paddle\/transactions\/([^/]+)$/, ({ match }) => {
      const txn = transactions.get(match[1]);
      if (fault("paddle", match[1], txn?.custom_data?.userId)?.status) return [503, paddleError("internal_error")];
      return txn ? [200, { data: txn }] : [404, paddleError("not_found")];
    }],
    ["POST", /^\/paddle\/subscriptions\/([^/]+)\/cancel$/, async ({ match, body }) => {
      const sub = subscriptions.get(match[1]);
      if (fault("paddle", match[1], sub?.custom_data?.userId)?.status) return [503, paddleError("internal_error")];
      if (!sub) return [404, paddleError("not_found")];
      if (sub.status === "canceled") return [400, paddleError("subscription_locked_canceled")];
      const updated =
        body?.effective_from === "immediately"
          ? await changeSubscription(sub.id, { status: "canceled" })
          : await changeSubscription(sub.id, { cancelAtPeriodEnd: true });
      return [200, { data: updated }];
    }],
    ["POST", /^\/paddle\/customers\/([^/]+)\/portal-sessions$/, ({ match }) => {
      if (fault("paddle", match[1])?.status) return [503, paddleError("internal_error")];
      if (!customers.has(match[1])) return [404, paddleError("not_found")];
      return [201, { data: { id: id("cpls"), customer_id: match[1], urls: { general: { overview: `https://customer-portal.paddle.com/cpl_fake?customer=${match[1]}` } } } }];
    }],
    // Called by the fake Paddle.js when the visitor pays in the overlay.
    ["POST", /^\/paddle\/__checkout$/, async ({ body }) => {
      const card = String(body?.card ?? "").replace(/\s/g, "");
      if (card === "4000000000000002") return [402, { error: "Your card was declined." }];
      const { sub, txn } = checkout({ email: body?.email, customData: body?.customData, priceId: body?.priceId });
      // Paddle notifies the app shortly after; the page confirms the payment on its own in the meantime.
      const webhookDelay = Number(body?.webhookDelayMs ?? 300);
      if (body?.webhooks !== false) {
        setTimeout(async () => {
          await sendWebhook("subscription.created", sub);
          await sendWebhook("transaction.completed", txn);
        }, webhookDelay);
      }
      return [200, { transaction_id: txn.id, subscription_id: sub.id }];
    }],
    ["POST", /^\/paddle\/__price-preview$/, () => [200, { total: "€39.00" }]],

    // ---------- control API for the tests ----------
    ["GET", /^\/control\/emails$/, ({ url }) => {
      const to = url.searchParams.get("to")?.toLowerCase();
      return [200, emails.filter((e) => !to || e.to === to)];
    }],
    ["GET", /^\/control\/messages$/, ({ url }) => {
      const to = url.searchParams.get("to");
      return [200, messages.filter((m) => !to || m.to === to)];
    }],
    ["GET", /^\/control\/webhooks$/, () => [200, webhooks]],
    ["POST", /^\/control\/faults$/, ({ body }) => {
      faults.push({ service: body.service, match: body.match ?? null, status: body.status ?? 500, remaining: body.times ?? null, delayMs: body.delayMs ?? 0, body: body.body });
      return [200, { ok: true }];
    }],
    ["DELETE", /^\/control\/faults$/, ({ url }) => {
      const match = url.searchParams.get("match");
      faults = match ? faults.filter((f) => f.match !== match) : [];
      return [200, { ok: true }];
    }],
    // A subscription created at Paddle without going through the page (e.g. an earlier purchase, or a renewal).
    ["POST", /^\/control\/paddle\/subscriptions$/, async ({ body }) => {
      const { sub, txn } = checkout({ email: body.email, customData: body.userId ? { userId: body.userId } : null });
      if (body.status && body.status !== "active") await changeSubscription(sub.id, { status: body.status, webhook: false });
      if (body.webhooks !== false) {
        await sendWebhook("subscription.created", subscriptions.get(sub.id));
        await sendWebhook("transaction.completed", txn);
      }
      return [200, { subscription: subscriptions.get(sub.id), transaction: txn }];
    }],
    ["PATCH", /^\/control\/paddle\/subscriptions\/([^/]+)$/, async ({ match, body }) => {
      const updated = await changeSubscription(match[1], body);
      return updated ? [200, updated] : [404, { error: "no such subscription" }];
    }],
    ["GET", /^\/control\/paddle\/subscriptions\/([^/]+)$/, ({ match }) => {
      const sub = subscriptions.get(match[1]);
      return sub ? [200, sub] : [404, { error: "no such subscription" }];
    }],
    // Sends any event, signed, as Paddle would (for out-of-order and replay tests).
    ["POST", /^\/control\/paddle\/webhook$/, async ({ body }) => [200, await sendWebhook(body.type, body.data)]],
  ];

  function paddleError(code) {
    return { error: { type: "request_error", code, detail: `Fake Paddle: ${code}` } };
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://localhost:${port}`);
    const chunks = [];
    for await (const c of req) chunks.push(c);
    let body = null;
    try {
      body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : null;
    } catch {
      body = null;
    }
    // The app's calls to the Paddle API must carry its key (the checkout proxy is the browser's, so it has none).
    if (url.pathname.startsWith("/paddle/") && url.pathname !== "/paddle/__checkout" && req.headers.authorization !== `Bearer ${paddleKey}`) {
      res.writeHead(403, { "content-type": "application/json" });
      return res.end(JSON.stringify(paddleError("forbidden")));
    }
    const route = routes.find(([method, re]) => method === req.method && re.test(url.pathname));
    if (!route) {
      res.writeHead(404, { "content-type": "application/json" });
      return res.end(JSON.stringify({ error: `fake: no route for ${req.method} ${url.pathname}` }));
    }
    try {
      const [status, payload] = await route[2]({ req, url, body, match: url.pathname.match(route[1]) });
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(payload));
    } catch (err) {
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: String(err) }));
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  return { url: `http://127.0.0.1:${port}`, close: () => new Promise((r) => server.close(r)) };
}
