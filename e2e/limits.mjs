// End-to-end test of the abuse limits (src/lib/budget-rules.ts) against a running production build whose emails and
// WhatsApp codes go to its log. Counters are pre-filled in rate_limits so no test has to send hundreds of emails.
// The server must have ADMIN_EMAILS=admin@example.com and the default limits. Usage:
//   SERVER_LOG=/tmp/server.log BASE_URL=http://localhost:3000 DATABASE_URL=... CRON_SECRET=... node e2e/limits.mjs
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright"); // uses the globally installed Playwright (NODE_PATH)
import { readFileSync, mkdirSync } from "node:fs";
import postgres from "postgres";
import assert from "node:assert/strict";

const BASE = process.env.BASE_URL || "http://localhost:3000";
const LOG = process.env.SERVER_LOG || "/tmp/server.log";
const SHOTS = process.env.SHOTS || "/tmp/shots";
const CRON_SECRET = process.env.CRON_SECRET;
mkdirSync(SHOTS, { recursive: true });
const sql = postgres(process.env.DATABASE_URL);
const run = Date.now();
const A = `limits+${run}@example.com`;
const A2 = `limits.second+${run}@example.com`;
const C = `signin.c+${run}@example.com`;
const D = `signin.d+${run}@example.com`;
const E = `signin.e+${run}@example.com`;
const O = `onboarding+${run}@example.com`;
const ADMIN = "admin@example.com";
const digits = String(run).slice(-7);
const PHONE = `+3519${digits}5`;
const UNKNOWN_PHONE = `+3519${digits}6`;
const DAY = 86_400;
const HOUR = 3_600;
const step = (s) => console.log("•", s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = () => readFileSync(LOG, "utf8");
const logOffset = () => log().length;

function emailsTo(to, since = 0) {
  return log()
    .slice(since)
    .split("📧 [dev email]")
    .filter((b) => b.startsWith(` to=${to} `));
}
const codesTo = (phone, since = 0) => log().slice(since).split("\n").filter((l) => l.includes(`[dev whatsapp] to=${phone} `));

async function eventually(check, what, tries = 40) {
  for (let i = 0; i < tries; i++) {
    if (await check()) return;
    await sleep(250);
  }
  throw new Error(`timed out waiting for: ${what}`);
}
const adminMail = (since, text) => eventually(() => emailsTo(ADMIN, since).some((m) => m.includes(text)), `admin email "${text}"`);

async function lastLink(to, pathPart, since = 0) {
  let links = [];
  await eventually(() => (links = emailsTo(to, since).flatMap((b) => b.match(new RegExp(`${BASE}${pathPart}[^\\s]+`, "g")) ?? [])).length, `${pathPart} email for ${to}`);
  return links.at(-1);
}

/** Start of the current fixed window, exactly as the app stores it in rate_limits.window_start. */
const windowStart = (seconds) => new Date(Math.floor(Date.now() / (seconds * 1000)) * seconds * 1000);
async function setCounter(key, seconds, count) {
  await sql`insert into rate_limits (key, window_start, count) values (${key}, ${windowStart(seconds)}, ${count})
            on conflict (key, window_start) do update set count = excluded.count`;
}
const counter = async (key, seconds) => (await sql`select count from rate_limits where key = ${key} and window_start = ${windowStart(seconds)}`)[0]?.count ?? 0;

async function requestLink(page, email, expectText) {
  await page.goto(`${BASE}/login`);
  await page.getByLabel("Email address").fill(email);
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  await page.getByText(expectText).first().waitFor();
}

async function emailSignIn(page, email, { expect = /\/(onboarding|dashboard)/ } = {}) {
  const since = logOffset();
  await requestLink(page, email, "Check your email");
  await page.goto(await lastLink(email, "/auth/verify", since));
  await page.getByRole("button", { name: "Continue" }).click();
  await page.waitForURL(expect);
}

async function requestPhoneCode(page, phone, expectText) {
  await page.goto(`${BASE}/login`);
  await page.getByRole("tab", { name: "Phone (WhatsApp)" }).click();
  await page.getByLabel("Phone number").fill(phone);
  await page.getByRole("button", { name: "Send me a code on WhatsApp" }).click();
  await page.getByText(expectText).first().waitFor();
}

async function cron() {
  const r = await fetch(`${BASE}/api/cron/check-switches`, { headers: { authorization: `Bearer ${CRON_SECRET}` } });
  assert.equal(r.status, 200);
  return r.json();
}

const userId = async (email) => (await sql`select id from users where email = ${email}`)[0]?.id;
const sessionsOf = async (id) => (await sql`select count(*)::int n from sessions where user_id = ${id}`)[0].n;

const browser = await chromium.launch();
const errors = [];
const newPage = async () => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(`${page.url()}: ${e}`));
  page.on("console", (m) => /Content Security Policy/i.test(m.text()) && errors.push(m.text()));
  page.on("dialog", (d) => d.accept());
  return page;
};

try {
  step("setup: clean counters and a fresh account");
  await sql`delete from rate_limits`;
  const a = await newPage();
  await emailSignIn(a, A);
  const aId = await userId(A);
  assert.ok(aId);
  await sql`update users set onboarded_at = now() where id = ${aId}`; // skip the guided setup
  // The server hashes the client's IP; find this machine's hash from the sign-in counter.
  const IP = (await sql`select key from rate_limits where key like 'login:ip:%' limit 1`)[0]?.key.slice("login:ip:".length);
  assert.ok(IP, "the local server sees a client IP");
  const p = await newPage();

  // ---------- sign-in emails ----------

  step("one address gets at most 10 sign-in emails a day");
  await setCounter(`login:email_day:${A}`, DAY, 10);
  let since = logOffset();
  await requestLink(p, A, "We've sent this address a lot of sign-in emails today");
  await sleep(500);
  assert.equal(emailsTo(A, since).length, 0, "no sign-in email past the address's daily limit");
  await setCounter(`login:email_day:${A}`, DAY, 0);

  step("one network gets at most 60 sign-in emails a day");
  await setCounter(`login:ip_day:${IP}`, DAY, 60);
  since = logOffset();
  await requestLink(p, C, "Too many sign-in requests from your network today");
  await sleep(500);
  assert.equal(emailsTo(C, since).length, 0);
  await setCounter(`login:ip_day:${IP}`, DAY, 0);

  step("sign-in emails site-wide: the admins are told at 80%…");
  await setCounter("budget:email:signin", DAY, 399);
  since = logOffset();
  await requestLink(p, C, "Check your email");
  await lastLink(C, "/auth/verify", since);
  await adminMail(since, "Sign-in emails: 80% of today's limit used");

  step("…and at the limit no more links go out, for anyone, and the admins are told once");
  await setCounter("budget:email:signin", DAY, 500);
  since = logOffset();
  await requestLink(p, D, "Sign-in emails are paused for today");
  await adminMail(since, "Sign-in emails: daily limit reached");
  assert.ok(emailsTo(ADMIN, since).some((m) => m.includes("SIGNIN_EMAILS_PER_DAY")), "the alert names the variable that raises the limit");
  assert.equal(emailsTo(D, since).length, 0);
  since = logOffset();
  await requestLink(p, E, "Sign-in emails are paused for today");
  await sleep(1000);
  assert.equal(emailsTo(E, since).length, 0);
  assert.equal(emailsTo(ADMIN, since).filter((m) => m.includes("limit")).length, 0, "one alert per limit an hour");
  await setCounter("budget:email:signin", DAY, 0);

  // ---------- emails a signed-in person triggers ----------

  step("a free account can trigger 30 emails a day; then they stop, and the admins hear about it");
  await setCounter(`mail:user:${aId}`, DAY, 30);
  await a.goto(`${BASE}/settings`);
  since = logOffset();
  await a.getByRole("button", { name: "Send me a test reminder email" }).click();
  await a.getByText("You've reached today's limit of 30 emails").waitFor();
  await adminMail(since, "An account hit its email limit");
  assert.ok(emailsTo(ADMIN, since).some((m) => m.includes(`/admin/users/${aId}`)), "the alert links to the account");
  assert.equal(emailsTo(A, since).length, 0, "no test reminder past the limit");

  step("with a subscription the limit is 100");
  await sql`update users set billing_status = 'active' where id = ${aId}`;
  await a.reload();
  since = logOffset();
  await a.getByRole("button", { name: "Send me a test reminder email" }).click();
  await a.getByText("Test reminder sent").waitFor();
  assert.ok(emailsTo(A, since).some((m) => m.includes("[Test] Please confirm")));
  await sql`update users set billing_status = 'none' where id = ${aId}`;

  step("all accounts on one network together: 150 a day");
  await setCounter(`mail:user:${aId}`, DAY, 0);
  await setCounter(`mail:ip:${IP}`, DAY, 150);
  await a.reload();
  since = logOffset();
  await a.getByRole("button", { name: "Send me a test reminder email" }).click();
  await a.getByText("A lot of emails have been sent from your network today").waitFor();
  assert.equal(emailsTo(A, since).length, 0);
  await setCounter(`mail:ip:${IP}`, DAY, 0);

  step("each address a test reminder goes to counts");
  await sql`insert into user_identities (user_id, kind, value) values (${aId}, 'email', ${A2})`;
  await setCounter(`mail:user:${aId}`, DAY, 0);
  await a.reload();
  await a.getByRole("button", { name: "Send me a test reminder email" }).click();
  await a.getByText("Test reminder sent").waitFor();
  assert.equal(await counter(`mail:user:${aId}`, DAY), 2);

  step("site-wide, emails people trigger stop at 500 a day");
  await setCounter("budget:email:user", DAY, 500);
  since = logOffset();
  await a.reload();
  await a.getByRole("button", { name: "Send me a test reminder email" }).click();
  await a.getByText("These emails are paused for today because of unusual activity").waitFor();
  await adminMail(since, "Emails people trigger (contacts, test reminders, confirmations): daily limit reached");
  assert.equal(emailsTo(A, since).length + emailsTo(A2, since).length, 0);
  await setCounter("budget:email:user", DAY, 0);

  // ---------- sign-in method changes ----------

  step("sign-in method changes (each one emails every address): 10 a day");
  await setCounter(`identity:change:${aId}`, DAY, 10);
  await a.goto(`${BASE}/settings`);
  const row = (text) => a.locator("#sign-in").getByTestId("sign-in-method").filter({ hasText: text });
  since = logOffset();
  await row(A2).getByRole("button", { name: "Make primary" }).click();
  await a.getByText("You've changed your sign-in methods a lot today").waitFor();
  assert.equal((await sql`select email from users where id = ${aId}`)[0].email, A, "the primary address didn't change");
  assert.equal(emailsTo(A, since).length + emailsTo(A2, since).length, 0, "no security notices");
  await setCounter(`identity:change:${aId}`, DAY, 0);

  // ---------- WhatsApp codes ----------

  step("WhatsApp codes site-wide: at the limit no code goes out, for known and unknown numbers alike");
  await sql`insert into user_identities (user_id, kind, value) values (${aId}, 'phone', ${PHONE})`;
  await setCounter("budget:phone_codes", DAY, 100);
  since = logOffset();
  await requestPhoneCode(p, UNKNOWN_PHONE, "We can't send a code to this number right now");
  await requestPhoneCode(p, PHONE, "We can't send a code to this number right now");
  await adminMail(since, "WhatsApp codes: daily limit reached");
  assert.equal(codesTo(PHONE, since).length, 0, "no code past the limit");
  await setCounter("budget:phone_codes", DAY, 0);

  step("below the limit the known number gets its code, and it's counted");
  since = logOffset();
  await requestPhoneCode(p, PHONE, "we sent it a 6-digit code on WhatsApp");
  await eventually(() => codesTo(PHONE, since).length === 1, "a code for the known number");
  assert.equal(await counter("budget:phone_codes", DAY), 1);
  await requestPhoneCode(p, UNKNOWN_PHONE, "we sent it a 6-digit code on WhatsApp");
  assert.equal(await counter("budget:phone_codes", DAY), 1, "an unknown number costs nothing");

  // ---------- changes ----------

  step("changes: 300 an hour per account, then saves wait");
  await setCounter(`write:user:${aId}`, HOUR, 300);
  await a.goto(`${BASE}/settings`);
  await a.getByLabel("Your full name").fill("Throttled Name");
  await a.locator("form", { has: a.getByLabel("Your full name") }).getByRole("button", { name: "Save" }).click();
  await a.getByText("You've made a lot of changes in the last hour").waitFor();
  assert.equal((await sql`select name from users where id = ${aId}`)[0].name, null, "the name wasn't saved");
  await a.goto(`${BASE}/contacts/new`);
  await a.getByLabel("Name", { exact: true }).fill("Busy Contact");
  await a.getByLabel("Email", { exact: true }).fill(`busy+${run}@example.com`);
  await a.getByRole("button", { name: "Add contact" }).click();
  await a.getByText("You've made a lot of changes in the last hour").waitFor();
  assert.equal((await sql`select count(*)::int n from recipients where user_id = ${aId}`)[0].n, 0);

  step("checking in is never limited");
  await sql`update users set last_check_in_at = now() - interval '5 days' where id = ${aId}`;
  await a.goto(`${BASE}/dashboard`);
  await eventually(async () => (await sql`select last_check_in_at > now() - interval '1 minute' ok from users where id = ${aId}`)[0].ok, "a check-in");
  await setCounter(`write:user:${aId}`, HOUR, 0);

  step("the guided setup can't be used to get past the 500-item limit");
  const o = await newPage();
  await emailSignIn(o, O, { expect: /\/onboarding/ });
  const oId = await userId(O);
  await sql`insert into items (user_id, kind, payload) select ${oId}, 'note', 'placeholder' from generate_series(1, 499)`;
  await o.reload();
  await o.getByLabel("Your name").fill("Olga Example");
  await o.getByLabel("Message", { exact: true }).fill("Hello.");
  await o.getByRole("button", { name: "+ Netflix" }).click();
  await o.getByRole("region", { name: "Write it down" }).getByRole("button", { name: "Continue" }).click();
  await o.getByText("You can store up to 500 items.").waitFor();
  assert.equal((await sql`select count(*)::int n from items where user_id = ${oId}`)[0].n, 499);
  await sql`delete from users where id = ${oId}`;

  // ---------- storage ----------

  step("event log: past its daily rows only the daily job's records are kept, with one marker saying so");
  const [{ t0 }] = await sql`select now() t0`;
  await setCounter("budget:events", DAY, 20_000);
  since = logOffset();
  const bad = await newPage();
  for (const n of [1, 2]) {
    await bad.goto(`${BASE}/auth/verify?token=not-a-real-token-${n}`); // recorded as auth.bad_link
    await bad.getByText("This link has expired").waitFor();
  }
  await cron();
  const since0 = (name) => sql`select count(*)::int n from app_events where at >= ${t0} and name = ${name}`;
  await eventually(async () => (await since0("cron.run"))[0].n >= 1, "the daily job's record");
  assert.equal((await since0("auth.bad_link"))[0].n, 0, "other events are dropped");
  assert.equal((await since0("events.capped"))[0].n, 1, "one marker");
  await adminMail(since, "Event log rows: daily limit reached");
  await setCounter("budget:events", DAY, 0);

  step("landing visits: past 300 new tracking combinations a day, visits are still counted, without them");
  const beacon = (body) => fetch(`${BASE}/api/visit`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
  const plain = async () =>
    (await sql`select coalesce(sum(count), 0)::int n from landing_visits where day = (now() at time zone 'UTC')::date and audience = 'investors'
               and variant = 'a' and source = '' and medium = '' and campaign = '' and content = ''`)[0].n;
  const before = await plain();
  await setCounter("visit:new_rows", DAY, 300);
  assert.equal((await beacon({ audience: "investors", variant: "a", campaign: `capped-${run}` })).status, 204);
  assert.equal((await sql`select count(*)::int n from landing_visits where campaign = ${`capped-${run}`}`)[0].n, 0, "no new row");
  assert.equal(await plain(), before + 1, "counted without its tracking values");
  await setCounter("visit:new_rows", DAY, 0);
  assert.equal((await beacon({ audience: "investors", variant: "a", campaign: `fresh-${run}` })).status, 204);
  assert.equal((await sql`select count(*)::int n from landing_visits where campaign = ${`fresh-${run}`}`)[0].n, 1, "below the cap, a new row");

  // ---------- the back office ----------

  step("the back office shows today's use of every limit, and who triggered the most emails");
  await setCounter(`mail:user:${aId}`, DAY, 12);
  await setCounter("budget:email:signin", DAY, 450);
  const admin = await newPage();
  await emailSignIn(admin, ADMIN, { expect: /\/(onboarding|dashboard|admin)/ });
  await admin.goto(`${BASE}/admin/system`);
  await admin.getByRole("heading", { name: "Daily limits" }).waitFor();
  for (const label of ["Sign-in emails", "Emails people trigger", "System emails (alert above)", "WhatsApp codes", "Event log rows"]) {
    await admin.getByRole("cell", { name: label, exact: true }).waitFor();
  }
  await admin.getByText("SIGNIN_EMAILS_PER_DAY").waitFor();
  await admin.getByText("Most emails triggered today").waitFor();
  await admin.getByRole("link", { name: A }).first().waitFor();
  await admin.getByText("Daily limits").scrollIntoViewIfNeeded();
  await admin.screenshot({ path: `${SHOTS}/limits-system.png`, fullPage: true });
  await admin.goto(`${BASE}/admin/users/${aId}`);
  await admin.getByText("Emails they triggered today").waitFor();
  await admin.getByText("12 of 30").waitFor();
  await setCounter("budget:email:signin", DAY, 0);

  // ---------- suspension ----------

  step("the admin suspends the account: it's signed out at once");
  assert.ok((await sessionsOf(aId)) >= 1);
  await admin.getByLabel("Reason (kept in the audit log)").fill("e2e: emailing strangers");
  await admin.getByRole("button", { name: "Suspend account" }).click();
  await admin.getByText("Account suspended: signed out everywhere").waitFor();
  await admin.screenshot({ path: `${SHOTS}/limits-suspended.png`, fullPage: true });
  const [s] = await sql`select suspended_at, suspended_reason from users where id = ${aId}`;
  assert.ok(s.suspended_at);
  assert.equal(s.suspended_reason, "e2e: emailing strangers");
  assert.equal(await sessionsOf(aId), 0, "all sessions ended");
  assert.equal((await sql`select count(*)::int n from admin_audit where action = 'user.suspend' and target_user_id = ${aId}`)[0].n, 1, "audited");
  await a.goto(`${BASE}/dashboard`);
  await a.waitForURL(/\/login/);

  step("a sign-in link doesn't open a suspended account");
  since = logOffset();
  await requestLink(a, A, "Check your email");
  await a.goto(await lastLink(A, "/auth/verify", since));
  await a.getByRole("button", { name: "Continue" }).click();
  await a.waitForURL(/suspended=1/);
  await a.getByText("This account is suspended").waitFor();
  assert.equal(await sessionsOf(aId), 0);

  step("its phone number is treated as unknown: no code is sent");
  since = logOffset();
  await requestPhoneCode(p, PHONE, "we sent it a 6-digit code on WhatsApp");
  await sleep(500);
  assert.equal(codesTo(PHONE, since).length, 0);

  step("its release switch is paused: no reminders while suspended");
  await sql`update users set switch_enabled = true, switch_status = 'active', billing_status = 'active',
            last_check_in_at = now() - interval '60 days' where id = ${aId}`;
  since = logOffset();
  await cron();
  let [u] = await sql`select switch_status, last_reminder_at from users where id = ${aId}`;
  assert.equal(u.switch_status, "active");
  assert.equal(u.last_reminder_at, null);
  assert.equal(emailsTo(A, since).length + emailsTo(A2, since).length, 0);

  step("the users list can show only suspended accounts");
  await admin.goto(`${BASE}/admin/users?filter=suspended`);
  await admin.getByRole("link", { name: A }).first().waitFor();

  step("lifting the suspension restarts the schedule from today, and they can sign in again");
  await admin.goto(`${BASE}/admin/users/${aId}`);
  await admin.getByRole("button", { name: "Lift the suspension" }).click();
  await admin.getByText("Suspension lifted").waitFor();
  [u] = await sql`select suspended_at, last_check_in_at > now() - interval '1 minute' fresh from users where id = ${aId}`;
  assert.equal(u.suspended_at, null);
  assert.ok(u.fresh, "the check-in schedule restarted");
  await emailSignIn(a, A, { expect: /\/dashboard/ });

  assert.deepEqual(errors, [], "no page errors or CSP violations");
  console.log("\n✅ LIMITS E2E PASSED");
} catch (err) {
  console.error("\n❌ FAILED:", err);
  process.exitCode = 1;
} finally {
  await sql`delete from rate_limits`; // leave no filled-up counter behind for the other suites
  await browser.close();
  await sql.end();
}
