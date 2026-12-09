// End-to-end test of the back office (/admin) against a running production build whose emails go to its log.
// The server must have ADMIN_EMAILS=admin@example.com. Usage:
//   SERVER_LOG=/tmp/server.log BASE_URL=http://localhost:3000 DATABASE_URL=... node e2e/admin.mjs
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright"); // uses the globally installed Playwright (NODE_PATH)
import { readFileSync, mkdirSync } from "node:fs";
import { createCipheriv, createHash, createHmac, randomBytes } from "node:crypto";
import postgres from "postgres";
import assert from "node:assert/strict";

const BASE = process.env.BASE_URL || "http://localhost:3000";
const LOG = process.env.SERVER_LOG || "/tmp/server.log";
const SHOTS = process.env.SHOTS || "/tmp/shots";
const ADMIN = "admin@example.com";
mkdirSync(SHOTS, { recursive: true });
const sql = postgres(process.env.DATABASE_URL);
const target = `target+${Date.now()}@example.com`;
const contactEmail = `contact+${Date.now()}@example.com`;
/** Encrypts like src/lib/crypto.ts, so the app can read rows this test writes straight to the database. */
function encrypt(plaintext) {
  const key = createHash("sha256").update(`looseends:v2:${process.env.ENCRYPTION_KEY}`).digest();
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([c.update(plaintext, "utf8"), c.final()]);
  return ["v2", iv.toString("base64url"), c.getAuthTag().toString("base64url"), ct.toString("base64url")].join(".");
}
const SECRET_NOTE = "Safe deposit box 42 at the old bank";
const step = (s) => console.log("•", s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function lastLink(to, pathPart) {
  for (let i = 0; i < 20; i++) {
    const blocks = readFileSync(LOG, "utf8").split("📧 [dev email]").filter((b) => b.includes(`to=${to} `));
    const links = blocks.flatMap((b) => b.match(new RegExp(`${BASE}${pathPart}[^\\s]+`, "g")) ?? []);
    if (links.length) return links.at(-1);
    await sleep(250);
  }
  throw new Error(`no ${pathPart} email for ${to}`);
}

async function signIn(page, email) {
  await page.goto(`${BASE}/login`);
  await page.getByLabel("Email address").fill(email);
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  await page.getByText("Check your email").waitFor();
  await page.goto(await lastLink(email, "/auth/verify"));
  await page.getByRole("button", { name: "Continue" }).click();
  await page.waitForURL(/\/(onboarding|dashboard)/);
}

const browser = await chromium.launch();
const errors = [];
const watch = (page) => {
  // CSP violations (the policy blocks something the page needs) and uncaught errors.
  page.on("console", (m) => /Content Security Policy/i.test(m.text()) && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(`${page.url()}: ${e}`));
  page.on("dialog", (d) => d.accept());
};
const adminCtx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const userCtx = await browser.newContext();
const page = await adminCtx.newPage();
const userPage = await userCtx.newPage();
watch(page);
watch(userPage);
const shot = (name) => page.screenshot({ path: `${SHOTS}/admin-${name}.png`, fullPage: true });
const audits = async (action) => (await sql`select count(*)::int n from admin_audit where action = ${action} and target_email = ${target}`)[0].n;

// Repeated runs would hit the sign-in limits (per address and per IP).
await sql`delete from login_tokens where email = ${ADMIN}`;
await sql`delete from rate_limits`;

try {
  step("the back office doesn't exist for visitors or ordinary users");
  assert.equal((await fetch(`${BASE}/admin`, { redirect: "manual" })).status, 404);
  assert.equal((await fetch(`${BASE}/admin/users`, { redirect: "manual" })).status, 404);
  assert.match((await fetch(`${BASE}/admin`)).headers.get("x-robots-tag") ?? "", /noindex/);
  await signIn(userPage, target);
  const [{ id: targetId }] = await sql`select id from users where email = ${target}`;
  const res = await userPage.goto(`${BASE}/admin`);
  assert.equal(res.status(), 404);
  const res2 = await userPage.goto(`${BASE}/admin/users/${targetId}`);
  assert.equal(res2.status(), 404);

  // Give the user a finished setup, a contact (with a claim link) and an item, straight in the database.
  await sql`update users set onboarded_at = now(), name = 'Tess Target' where id = ${targetId}`;
  const [{ id: contactId }] = await sql`
    insert into recipients (user_id, name, email, claim_token_hash, claim_link_sent_at)
    values (${targetId}, 'Cora Contact', ${contactEmail}, ${"h" + Date.now()}, now()) returning id`;
  await sql`insert into items (user_id, kind, payload) values (${targetId}, 'bank', ${encrypt(JSON.stringify({ title: "ING", reference: "1234", notes: SECRET_NOTE }))})`;
  await userPage.goto(`${BASE}/dashboard`);
  assert.equal(await userPage.getByRole("link", { name: "Back office" }).count(), 0);

  step("an admin signs in and sees the overview");
  await signIn(page, ADMIN);
  await page.goto(`${BASE}/admin`);
  await page.getByRole("heading", { name: "Overview" }).waitFor();
  await page.getByText("Needs attention").waitFor();
  await shot("01-overview");

  step("a navigation request can't skip the admin check (it renders the page without its layout)");
  let nav = null;
  const onRequest = (r) => {
    const h = r.headers();
    if (r.url().includes("/admin/users") && h["next-router-state-tree"] && !h["next-router-prefetch"]) nav ??= { url: r.url(), headers: h };
  };
  page.on("request", onRequest);
  await page.locator('a[href="/admin/users"]').first().click();
  await page.waitForURL(/\/admin\/users/);
  await page.getByText(target).first().waitFor();
  page.off("request", onRequest);
  assert.ok(nav, "no navigation request captured");
  const navHeaders = Object.fromEntries(Object.entries(nav.headers).filter(([k]) => ["rsc", "next-router-state-tree", "next-url"].includes(k)));
  const userCookie = (await userCtx.cookies()).map((c) => `${c.name}=${c.value}`).join("; ");
  for (const [who, cookie] of [["a visitor", ""], ["an ordinary user", userCookie]]) {
    const body = await (await fetch(nav.url, { headers: { ...navHeaders, cookie }, redirect: "manual" })).text();
    assert.ok(!body.includes(target), `${who} could read the users list through a navigation request`);
  }

  step("sent emails are logged, encrypted, with their secret links redacted");
  const [mail] = await sql`select * from email_log where "to" = ${target} and kind = 'login' order by created_at desc limit 1`;
  assert.ok(mail, "login email logged");
  assert.equal(mail.status, "logged");
  assert.ok(!mail.text.includes("Sign in"), "stored body is encrypted");
  await page.goto(`${BASE}/admin/emails?q=${encodeURIComponent(target)}`);
  await page.getByRole("link", { name: /sign-in link/ }).first().click();
  await page.waitForURL(/\/admin\/emails\/[0-9a-f-]+$/);
  const plain = await page.locator("pre").first().innerText();
  assert.match(plain, /auth\/verify\?token=\[redacted\]/);
  assert.doesNotMatch(plain, /token=[A-Za-z0-9_-]{20,}/);
  const frame = page.frames().find((f) => f !== page.mainFrame());
  assert.ok(frame, "html preview frame");
  await frame.getByText("Click the button below to sign in").waitFor();
  await shot("02-email");

  step("find the user and open their page");
  await page.goto(`${BASE}/admin/users`);
  await page.getByPlaceholder("Search…").fill(contactEmail); // search finds users by their contacts' emails too
  await page.getByRole("button", { name: "Search" }).click();
  await page.getByRole("link", { name: target }).click();
  await page.waitForURL(`**/admin/users/${targetId}`);
  await page.getByText("Cora Contact").waitFor();
  await page.getByText("Bank account").waitFor();
  await page.getByText("Contents are encrypted and are deliberately not shown").waitFor();
  assert.ok(!(await page.content()).includes(SECRET_NOTE), "vault contents never shown");
  await shot("03-user");

  step("turn the switch on for free, check in, run the daily check");
  await page.getByRole("button", { name: "Turn on (free)" }).click();
  await page.getByText("The release switch is on.").waitFor();
  assert.equal((await sql`select switch_enabled from users where id = ${targetId}`)[0].switch_enabled, true);
  assert.equal(await audits("user.switch_on"), 1);
  await page.getByRole("button", { name: "Record a check-in" }).click();
  await page.getByText("Check-in recorded.").waitFor();
  await page.getByRole("button", { name: "Run the daily check now" }).click();
  await page.getByText("Switch check ran for this user.").waitFor();
  await page.getByRole("button", { name: "Turn off" }).click();
  await page.getByText("The release switch is off.").waitFor();
  assert.equal((await sql`select switch_enabled from users where id = ${targetId}`)[0].switch_enabled, false);

  step("edit raw fields: bad values are refused, good ones saved and audited");
  await page.goto(`${BASE}/admin/data/users/${targetId}`);
  await page.getByLabel(/^last_check_in_at/).fill("yesterday-ish");
  await page.getByRole("button", { name: "Save changes" }).click();
  await page.getByText("must be a date and time").waitFor();
  await page.getByLabel(/^last_check_in_at/).fill((await sql`select last_check_in_at from users where id = ${targetId}`)[0].last_check_in_at.toISOString());
  await page.getByLabel(/^check_in_interval_days/).fill("45");
  await page.getByLabel(/^name/).fill("Tess Edited");
  await page.getByRole("button", { name: "Save changes" }).click();
  await page.getByText("Saved name, checkInIntervalDays.").waitFor();
  const [edited] = await sql`select name, check_in_interval_days from users where id = ${targetId}`;
  assert.deepEqual([edited.name, edited.check_in_interval_days], ["Tess Edited", 45]);
  const [log] = await sql`select details from admin_audit where action = 'data.update.users' and target_user_id = ${targetId}`;
  assert.equal(log.details.changes.name.from, "Tess Target");
  await shot("04-raw-edit");

  step("changing a contact's email revokes their claim link");
  await page.goto(`${BASE}/admin/data/recipients/${contactId}`);
  await page.getByLabel(/^email/).fill(`new-${contactEmail}`);
  await page.getByRole("button", { name: "Save changes" }).click();
  await page.getByText("Saved email.").waitFor();
  const [c] = await sql`select email, claim_token_hash from recipients where id = ${contactId}`;
  assert.equal(c.email, `new-${contactEmail}`);
  assert.equal(c.claim_token_hash, null);

  step("the database browser hides secrets");
  await page.goto(`${BASE}/admin/data`);
  await page.getByText("Trusted contacts").waitFor();
  await page.goto(`${BASE}/admin/data/items?col=userId&val=${targetId}`);
  await page.getByRole("cell", { name: "encrypted" }).first().waitFor();
  assert.ok(!(await page.content()).includes(SECRET_NOTE));
  await page.goto(`${BASE}/admin/data/sessions?col=userId&val=${targetId}`);
  const hashCell = await page.locator("tbody tr td").first().innerText();
  assert.match(hashCell, /^.{10}…$/);
  assert.equal((await page.goto(`${BASE}/admin/data/nope`)).status(), 404);
  assert.equal((await page.goto(`${BASE}/admin/data/users/not-a-uuid`)).status(), 404);

  step("Paddle webhooks are recorded with their outcome");
  const event = {
    event_id: `evt_admin${Date.now()}`,
    event_type: "subscription.created",
    occurred_at: new Date().toISOString(),
    data: {
      id: "sub_admin1",
      status: "active",
      customer_id: "ctm_admin1",
      updated_at: new Date().toISOString(),
      custom_data: { userId: targetId },
      current_billing_period: { starts_at: new Date().toISOString(), ends_at: new Date(Date.now() + 365 * 86400e3).toISOString() },
      scheduled_change: null,
    },
  };
  const body = JSON.stringify(event);
  const ts = Math.floor(Date.now() / 1000);
  const h1 = createHmac("sha256", process.env.PADDLE_WEBHOOK_SECRET).update(`${ts}:${body}`).digest("hex");
  const send = () => fetch(`${BASE}/api/paddle/webhook`, { method: "POST", headers: { "paddle-signature": `ts=${ts};h1=${h1}` }, body });
  assert.equal((await send()).status, 200);
  assert.equal((await send()).status, 200); // Paddle retries share the event id
  const [ev] = await sql`select * from billing_events where id = ${event.event_id}`;
  assert.equal(ev.outcome, "applied");
  assert.equal(ev.deliveries, 2);
  assert.equal(ev.user_id, targetId);
  await page.goto(`${BASE}/admin/payments`);
  await page.getByRole("link", { name: "subscription.created" }).first().click();
  await page.getByText("delivered 2 times").waitFor();
  await page.getByText('"sub_admin1"').first().waitFor();
  await shot("05-payment-event");

  step("sign the user out everywhere");
  await page.goto(`${BASE}/admin/users/${targetId}`);
  await page.getByRole("button", { name: "Sign out everywhere" }).click();
  await page.getByText("Signed out everywhere.").waitFor();
  await userPage.goto(`${BASE}/dashboard`);
  await userPage.waitForURL("**/login");

  step("system page: run the daily job, reset rate limits");
  await page.goto(`${BASE}/admin/system`);
  await page.getByRole("button", { name: "Run it now" }).click();
  await page.getByText("Daily check finished").waitFor();
  await page.getByRole("button", { name: "Reset all counters" }).click();
  await page.getByText(/Cleared \d+ rate-limit counters/).waitFor();
  await shot("06-system");

  step("deleting an account needs its email typed, and cancels billing first (Paddle unreachable → nothing deleted)");
  await page.goto(`${BASE}/admin/users/${targetId}`);
  await page.getByLabel(/^Type .* to delete/).fill("wrong@example.com");
  await page.getByRole("button", { name: "Delete account" }).click();
  await page.getByText("Type the user's email address to confirm.").waitFor();
  await page.getByLabel(/^Type .* to delete/).fill(target);
  await page.getByRole("button", { name: "Delete account" }).click();
  await page.getByText(/Paddle couldn't cancel the subscription/).waitFor();
  assert.equal((await sql`select count(*)::int n from users where id = ${targetId}`)[0].n, 1);
  await sql`update users set billing_status = 'canceled' where id = ${targetId}`;
  await page.getByLabel(/^Type .* to delete/).fill(target);
  await page.getByRole("button", { name: "Delete account" }).click();
  await page.waitForURL("**/admin/users?deleted=1");
  assert.equal((await sql`select count(*)::int n from users where id = ${targetId}`)[0].n, 0);

  step("the audit log keeps every change, even for deleted users");
  await page.goto(`${BASE}/admin/audit?q=${encodeURIComponent(target)}`);
  for (const a of ["user.delete", "user.sign_out_all", "data.update.recipients", "data.update.users", "user.switch_on"]) {
    await page.getByText(a, { exact: false }).first().waitFor();
  }
  await shot("07-audit");

  step("no page errors or Content-Security-Policy violations");
  assert.deepEqual(errors, []);
  console.log("\n✅ ALL BACK-OFFICE CHECKS PASSED");
} finally {
  await browser.close();
  await sql.end();
}
