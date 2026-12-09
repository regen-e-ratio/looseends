// End-to-end test of the event log, error groups, alerts, the daily digest and the browser telemetry endpoint,
// against a running production build whose emails go to its log, started with ADMIN_EMAILS=admin@example.com. Usage:
//   SERVER_LOG=/tmp/server.log BASE_URL=http://localhost:3000 DATABASE_URL=... CRON_SECRET=... node e2e/observability.mjs
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright"); // uses the globally installed Playwright (NODE_PATH)
import { readFileSync } from "node:fs";
import postgres from "postgres";
import assert from "node:assert/strict";

const BASE = process.env.BASE_URL || "http://localhost:3000";
const LOG = process.env.SERVER_LOG || "/tmp/server.log";
const ADMIN = "admin@example.com";
const sql = postgres(process.env.DATABASE_URL);
const stamp = Date.now();
const step = (s) => console.log("•", s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Polls the database until `query` returns rows (events are written right after the response). */
async function waitRows(query, what, tries = 40) {
  for (let i = 0; i < tries; i++) {
    const rows = await query();
    if (rows.length) return rows;
    await sleep(250);
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** Only emails sent since this test started (the server log may hold earlier runs). */
const logStart = readFileSync(LOG, "utf8").length;
const emailsTo = (to) => readFileSync(LOG, "utf8").slice(logStart).split("📧 [dev email]").filter((b) => b.includes(`to=${to} `));
async function waitEmail(to, subjectPart) {
  for (let i = 0; i < 40; i++) {
    const m = emailsTo(to).filter((b) => b.includes(subjectPart));
    if (m.length) return m.at(-1);
    await sleep(250);
  }
  throw new Error(`no email "${subjectPart}" to ${to}`);
}

async function lastLink(to, pathPart) {
  for (let i = 0; i < 20; i++) {
    const links = emailsTo(to).flatMap((b) => b.match(new RegExp(`${BASE}${pathPart}[^\\s]+`, "g")) ?? []);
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
  await page.waitForURL(/\/(onboarding|dashboard|admin)/);
}

const telemetry = (body, headers = {}) =>
  fetch(`${BASE}/api/telemetry`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE, "sec-fetch-site": "same-origin", "x-real-ip": `10.9.${stamp % 250}.1`, ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

await sql`delete from login_tokens where email = ${ADMIN}`;
await sql`delete from rate_limits`;
await sql`delete from app_events`;
await sql`delete from error_groups`;
await sql`delete from admin_audit where action like 'errors.%'`;

const browser = await chromium.launch();
const errors = [];
const ctx = await browser.newContext();
const page = await ctx.newPage();
page.on("console", (m) => /Content Security Policy/i.test(m.text()) && errors.push(m.text()));
page.on("pageerror", (e) => !/e2e-|Test error from the back office/.test(String(e)) && errors.push(`${page.url()}: ${e}`));
const beacons = [];
page.on("request", (r) => r.url().endsWith("/api/telemetry") && beacons.push(r));

try {
  step("a bad sign-in link is recorded as a security event");
  await page.goto(`${BASE}/auth/verify?token=not-a-real-token-${stamp}`);
  await page.getByText("This link has expired").waitFor();
  await waitRows(() => sql`select * from app_events where name = 'auth.bad_link'`, "auth.bad_link");

  step("admin signs in and opens a page that fails on purpose");
  await signIn(page, ADMIN);
  await page.goto(`${BASE}/admin/system/test-error`);
  await page.getByText("Something went wrong").waitFor();
  const reference = (await page.getByText(/^Reference: /).textContent()).replace("Reference: ", "").trim();
  assert.ok(reference.length > 3, "the error page shows a reference");

  step("the server error is stored with its digest, user and source-mapped stack, and grouped");
  const [serverErr] = await waitRows(() => sql`select * from app_events where name = 'request.error' and digest = ${reference}`, "server error");
  assert.equal(serverErr.level, "error");
  assert.equal(serverErr.source, "server");
  assert.match(serverErr.message, /Test error from the back office/);
  assert.equal(serverErr.route, "/admin/system/test-error");
  assert.ok(serverErr.user_id, "linked to the signed-in admin");
  assert.match(serverErr.details.stack, /at .* \(src\/app\/admin\/system\/test-error\/page\.tsx:\d+:\d+\)/, "source-mapped stack");
  assert.equal(serverErr.details.routeType, "render");
  const [group] = await sql`select * from error_groups where fingerprint = ${serverErr.fingerprint}`;
  assert.equal(group.status, "open");
  assert.equal(group.count, 1);

  step("the browser reports the same error page (same digest), without opening a second group");
  const [clientErr] = await waitRows(() => sql`select * from app_events where name = 'client.error_page' and digest = ${reference}`, "client error page report");
  assert.equal(clientErr.source, "client");
  assert.equal(clientErr.level, "warn", "counted once, on the server side");
  assert.match(clientErr.message, /Error page shown for a server error/);
  assert.equal(clientErr.fingerprint, null);
  assert.equal(beacons.every((r) => r.url() === `${BASE}/api/telemetry`), true);

  step("admins get an alert email about the new error");
  const alert = await waitEmail(ADMIN, "A new error");
  assert.match(alert, /request\.error/);
  assert.match(alert, new RegExp(`/admin/errors/${serverErr.fingerprint}`));

  step("the same error again: same group, count 2, no second alert within the hour");
  await page.goto(`${BASE}/admin/system/test-error`);
  await page.getByText("Something went wrong").waitFor();
  await waitRows(() => sql`select * from error_groups where fingerprint = ${serverErr.fingerprint} and count = 2`, "group count 2");
  await sleep(500);
  assert.equal(emailsTo(ADMIN).filter((b) => b.includes("new error")).length, 1);

  step("the Errors page lists it; resolving it, then a recurrence reopens it");
  await page.goto(`${BASE}/admin/errors`);
  await page.getByText("Test error from the back office").first().waitFor();
  await page.goto(`${BASE}/admin/errors/${serverErr.fingerprint}`);
  await page.getByText("Stack trace (latest)").waitFor();
  await page.getByRole("button", { name: "Resolve" }).click();
  await page.getByText("Marked resolved.").waitFor();
  assert.equal((await sql`select status from error_groups where fingerprint = ${serverErr.fingerprint}`)[0].status, "resolved");
  assert.equal((await sql`select count(*)::int n from admin_audit where action = 'errors.resolve'`)[0].n, 1);
  await page.goto(`${BASE}/admin/system/test-error`);
  await page.getByText("Something went wrong").waitFor();
  const [reopened] = await waitRows(() => sql`select * from error_groups where fingerprint = ${serverErr.fingerprint} and status = 'open'`, "reopened group");
  assert.match(reopened.status_changed_by, /reopened/);
  assert.equal(reopened.notified_at, null, "a returning error is alerted again (after the quiet hour)");

  step("muting keeps it quiet");
  await page.goto(`${BASE}/admin/errors/${serverErr.fingerprint}`);
  await page.getByRole("button", { name: "Mute" }).click();
  await page.getByText("Marked muted.").waitFor();
  await page.goto(`${BASE}/admin/system/test-error`);
  await page.getByText("Something went wrong").waitFor();
  await waitRows(() => sql`select * from error_groups where fingerprint = ${serverErr.fingerprint} and count = 4`, "group count 4");
  assert.equal((await sql`select status from error_groups where fingerprint = ${serverErr.fingerprint}`)[0].status, "muted");

  step("uncaught browser errors and rejections are reported, with tokens and emails scrubbed");
  await page.goto(`${BASE}/privacy?token=secret-${stamp}`);
  await page.waitForLoadState("networkidle");
  await page.evaluate((s) => {
    setTimeout(() => {
      throw new Error(`e2e-boom for someone@example.com with le_at_${s}abcdefghijklmnopqrstuvwxyz0123456789`);
    });
    Promise.reject(new Error("e2e-rejection"));
  }, stamp);
  const [boom] = await waitRows(() => sql`select * from app_events where name = 'client.error' and message like 'e2e-boom%'`, "client error");
  assert.ok(!boom.message.includes("someone@example.com"), "email scrubbed");
  assert.ok(!boom.message.includes(`le_at_${stamp}`), "token scrubbed");
  assert.match(boom.message, /\[email\]/);
  assert.equal(boom.route, `${BASE}/privacy`, "query string (and its token) removed");
  assert.ok(boom.fingerprint, "browser errors without a digest are grouped");
  assert.ok(boom.user_id, "linked to the signed-in user");
  await waitRows(() => sql`select * from app_events where name = 'client.unhandled_rejection' and message = 'e2e-rejection'`, "rejection");

  step("telemetry endpoint: same-origin only, validated, size-limited, noise dropped, vitals stored");
  assert.equal((await telemetry({ events: [] }, { origin: "https://evil.example" })).status, 403);
  assert.equal((await telemetry({ events: [] }, { "sec-fetch-site": "cross-site" })).status, 403);
  assert.equal((await telemetry("not json")).status, 400);
  assert.equal((await telemetry({ events: [{ type: "error", kind: "window", message: "x", url: "/" , extra: 1 }].concat(Array(11).fill({ type: "error", kind: "window", message: "x", url: "/" })) })).status, 400);
  assert.equal((await telemetry("x".repeat(40_000))).status, 413);
  const noise = await telemetry({ events: [{ type: "error", kind: "window", message: `e2e-noise ${stamp}`, stack: "at foo (chrome-extension://abc/x.js:1:1)", url: "/" }] });
  assert.equal(noise.status, 204);
  const vital = await telemetry({ events: [{ type: "vital", metric: "LCP", value: 1234.5, rating: "good", url: `${BASE}/access/sometoken123` }] });
  assert.equal(vital.status, 204);
  await sleep(300);
  assert.equal((await sql`select count(*)::int n from app_events where message like ${`e2e-noise ${stamp}%`}`)[0].n, 0);
  const [v] = await waitRows(() => sql`select * from app_events where name = 'web_vital' and details->>'value' = '1234.5'`, "web vital");
  assert.equal(v.details.metric, "LCP");
  assert.equal(v.duration_ms, 1235);
  assert.equal(v.route, `${BASE}/access/[token]`);

  step("telemetry is rate limited per IP, and hitting a limit is recorded once");
  const ip = { "x-real-ip": `10.8.${stamp % 250}.2` };
  const statuses = [];
  for (let i = 0; i < 32; i++) statuses.push((await telemetry({ events: [{ type: "vital", metric: "CLS", value: 0.01, rating: "good", url: "/" }] }, ip)).status);
  assert.equal(statuses.filter((s) => s === 429).length, 2);
  const limited = await waitRows(() => sql`select * from app_events where name = 'auth.rate_limited' and details->>'kind' = 'telemetry:ip'`, "rate limit event");
  assert.equal(limited.length, 1);
  assert.ok(!JSON.stringify(limited).includes("10.8."), "no IPs stored");

  step("the daily job records its run, prunes old events and sends the digest");
  await sql`insert into app_events (at, level, source, name, message) values (now() - interval '20 days', 'info', 'server', 'e2e.old_info', 'old'), (now() - interval '20 days', 'error', 'server', 'e2e.old_error', 'old')`;
  // Renewal reminders: one subscriber renewing in 10 days gets one; one who cancelled doesn't.
  const renewing = `renewing+${stamp}@example.com`;
  const cancelling = `cancelling+${stamp}@example.com`;
  await sql`insert into users (email, billing_status, billing_period_ends_at) values (${renewing}, 'active', now() + interval '10 days')`;
  await sql`insert into users (email, billing_status, billing_period_ends_at, billing_cancels_at) values (${cancelling}, 'active', now() + interval '10 days', now() + interval '10 days')`;
  const cron = await fetch(`${BASE}/api/cron/check-switches`, { headers: { authorization: `Bearer ${process.env.CRON_SECRET}` } });
  assert.equal(cron.status, 200);
  const cronBody = await cron.json();
  assert.ok(cronBody.renewalReminders.sent >= 1);
  const reminder = await waitEmail(renewing, "renews on");
  assert.match(reminder, /Manage my subscription|Settings/);
  assert.equal(emailsTo(cancelling).length, 0, "no reminder for a cancelled subscription");
  const [renewed] = await sql`select renewal_reminder_for = billing_period_ends_at as done from users where email = ${renewing}`;
  assert.ok(renewed.done, "remembered, so it's sent once per renewal");
  await sql`delete from users where email in (${renewing}, ${cancelling})`;
  assert.ok(cronBody.pruned.deleted >= 1);
  assert.equal(cronBody.digest.sentTo, 1);
  const [run] = await sql`select * from app_events where name = 'cron.run'`;
  assert.ok(run.duration_ms >= 0);
  assert.equal((await sql`select count(*)::int n from app_events where name = 'e2e.old_info'`)[0].n, 0, "old info pruned");
  assert.equal((await sql`select count(*)::int n from app_events where name = 'e2e.old_error'`)[0].n, 1, "errors kept 90 days");
  const digest = await waitEmail(ADMIN, "Daily digest");
  assert.match(digest, /needs a look/);
  assert.match(digest, /Daily job: ok/);
  assert.equal((await fetch(`${BASE}/api/cron/check-switches`)).status, 401);

  step("back-office pages: logs with filters, one event, one request, system, overview, user");
  await page.goto(`${BASE}/admin/logs?level=error&hours=24`);
  await page.getByText("e2e-boom").first().waitFor();
  await page.goto(`${BASE}/admin/logs?name=cron.&hours=24`);
  await page.getByText("cron.run").first().waitFor();
  await page.goto(`${BASE}/admin/logs?hours=2160&digest=${encodeURIComponent(reference)}`);
  await page.getByText("client.error_page").first().waitFor();
  await page.getByText("request.error").first().waitFor();
  await page.goto(`${BASE}/admin/logs/${boom.id}`);
  await page.getByText("this text is untrusted").waitFor();
  await page.goto(`${BASE}/admin/logs/request/${encodeURIComponent("req-" + stamp)}`);
  await page.getByText("Nothing here.").waitFor();
  await page.goto(`${BASE}/admin/system`);
  await page.getByText("Scheduled runs, last 14 days").waitFor();
  await page.getByRole("cell", { name: "LCP" }).waitFor();
  await page.screenshot({ path: `${process.env.SHOTS || "/tmp"}/obs-system.png`, fullPage: true });
  await page.goto(`${BASE}/admin`);
  await page.getByText("Open error groups").waitFor();
  await page.getByText("Daily job").waitFor();
  const [adminUser] = await sql`select id from users where email = ${ADMIN}`;
  await page.goto(`${BASE}/admin/users/${adminUser.id}`);
  await page.getByText("Recent events").waitFor();
  await page.goto(`${BASE}/admin/errors?status=all`);
  const testRow = page.getByRole("row").filter({ hasText: "Test error from the back office" });
  assert.equal((await testRow.getByRole("cell").nth(3).textContent()).trim(), "4", "last-24-hours count is per group");
  const boomRow = page.getByRole("row").filter({ hasText: "e2e-boom" });
  assert.equal((await boomRow.getByRole("cell").nth(3).textContent()).trim(), "1");
  await page.screenshot({ path: `${process.env.SHOTS || "/tmp"}/obs-errors.png`, fullPage: true });
  await page.goto(`${BASE}/admin/errors/${boom.fingerprint}`);
  await page.getByText("Reported by visitors").waitFor();
  await page.screenshot({ path: `${process.env.SHOTS || "/tmp"}/obs-error-group.png`, fullPage: true });

  step("nothing secret in the whole event log");
  const all = JSON.stringify(await sql`select * from app_events`);
  for (const bad of ["someone@example.com", ADMIN, `secret-${stamp}`, process.env.CRON_SECRET, "le_session"]) {
    assert.ok(!all.includes(bad), `event log contains ${bad}`);
  }

  step("no page errors or Content-Security-Policy violations");
  assert.deepEqual(errors, []);
  console.log("\n✅ ALL OBSERVABILITY CHECKS PASSED");
} finally {
  await browser.close();
  await sql.end();
}
