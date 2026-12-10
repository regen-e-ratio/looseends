// End-to-end test of sign-in methods (several emails and phones per account) against a running production build whose
// emails and WhatsApp codes go to its log. The server must have ADMIN_EMAILS=admin@example.com. Usage:
//   SERVER_LOG=/tmp/server.log BASE_URL=http://localhost:3000 DATABASE_URL=... node e2e/sign-in-methods.mjs
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright"); // uses the globally installed Playwright (NODE_PATH)
import { readFileSync, mkdirSync } from "node:fs";
import postgres from "postgres";
import assert from "node:assert/strict";

const BASE = process.env.BASE_URL || "http://localhost:3000";
const LOG = process.env.SERVER_LOG || "/tmp/server.log";
const SHOTS = process.env.SHOTS || "/tmp/shots";
mkdirSync(SHOTS, { recursive: true });
const sql = postgres(process.env.DATABASE_URL);
const run = Date.now();
const A1 = `owner+${run}@example.com`;
const A2 = `owner.work+${run}@example.com`;
const B = `other+${run}@example.com`;
const OLD = `legacy+${run}@example.com`;
const ADMIN = "admin@example.com";
// Unique per run so repeated runs don't collide (Portuguese mobile range, 9 digits).
const digits = String(run).slice(-7);
const PHONE = `+3519${digits}1`;
const PHONE_TYPED = `+351 9${digits.slice(0, 2)} ${digits.slice(2, 5)} ${digits.slice(5)}1`;
const UNKNOWN_PHONE = `+3519${digits}2`;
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

async function lastLink(to, pathPart, since = 0) {
  for (let i = 0; i < 20; i++) {
    const links = emailsTo(to, since).flatMap((b) => b.match(new RegExp(`${BASE}${pathPart}[^\\s]+`, "g")) ?? []);
    if (links.length) return links.at(-1);
    await sleep(250);
  }
  throw new Error(`no ${pathPart} email for ${to}`);
}

async function lastCode(phone, since = 0) {
  for (let i = 0; i < 20; i++) {
    const codes = [...log().slice(since).matchAll(new RegExp(`💬 \\[dev whatsapp\\] to=\\${phone} code=(\\d{6})`, "g"))].map((m) => m[1]);
    if (codes.length) return codes.at(-1);
    await sleep(250);
  }
  throw new Error(`no code for ${phone}`);
}

async function emailSignIn(page, email, { expect = /\/(onboarding|dashboard)/ } = {}) {
  const since = logOffset();
  if (!page.url().includes("/login")) await page.goto(`${BASE}/login`);
  await page.getByLabel("Email address").fill(email);
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  await page.getByText("Check your email").waitFor();
  await page.goto(await lastLink(email, "/auth/verify", since));
  await page.getByRole("button", { name: "Continue" }).click();
  await page.waitForURL(expect);
}

const userId = async (email) => (await sql`select id from users where email = ${email}`)[0]?.id;
const methods = async (id) => (await sql`select kind, value from user_identities where user_id = ${id} order by created_at`).map((r) => `${r.kind}:${r.value}`);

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
const signOut = (page) => page.context().clearCookies();

// Repeated runs would hit the sign-in and code limits.
await sql`delete from rate_limits`;

try {
  step("signing up by email creates the account and its first sign-in method");
  const a = await newPage();
  await emailSignIn(a, A1);
  const aId = await userId(A1);
  assert.ok(aId);
  await sql`update users set onboarded_at = now() where id = ${aId}`; // skip the guided setup
  assert.deepEqual(await methods(aId), [`email:${A1}`]);

  step("Settings lists the sign-in methods, the first address as primary");
  await a.goto(`${BASE}/settings`);
  const card = a.locator("#sign-in");
  await card.getByText("Sign-in methods").waitFor();
  assert.equal(await card.getByTestId("sign-in-method").count(), 1);
  await card.getByTestId("sign-in-method").getByText("Primary", { exact: true }).waitFor();
  await a.screenshot({ path: `${SHOTS}/sign-in-settings-1.png`, fullPage: true });

  step("an address already on another account can't be added");
  const b = await newPage();
  await emailSignIn(b, B);
  const bId = await userId(B);
  await sql`update users set onboarded_at = now() where id = ${bId}`;
  await card.getByRole("button", { name: "Add an email address" }).click();
  await card.getByLabel("New email address").fill(B);
  await card.getByRole("button", { name: "Send confirmation link" }).click();
  await card.getByText("used by another Loose Ends account").waitFor();
  assert.equal(emailsTo(B).filter((m) => m.includes("Confirm your email address")).length, 0);

  step("adding an address sends it a confirmation link; nothing is added yet");
  let since = logOffset();
  await card.getByLabel("New email address").fill(` ${A2.toUpperCase()} `);
  await card.getByRole("button", { name: "Send confirmation link" }).click();
  await card.getByText(`We sent a confirmation link to ${A2}`).waitFor();
  const confirmLink = await lastLink(A2, "/auth/confirm-email", since);
  assert.deepEqual(await methods(aId), [`email:${A1}`]);

  step("a scanner opening the link (GET) doesn't confirm it");
  const scan = await fetch(confirmLink);
  assert.equal(scan.status, 200);
  assert.equal((await sql`select count(*)::int n from user_identities where value = ${A2}`)[0].n, 0);

  step("another signed-in account can't use the link");
  await b.goto(confirmLink);
  await b.getByText("Wrong account").waitFor();
  assert.equal(await b.getByRole("button", { name: /^Add / }).count(), 0);

  step("opened while signed out, the link asks to sign in to the right account, then comes back");
  const fresh = await newPage();
  await fresh.goto(confirmLink);
  await fresh.getByText("Sign in to confirm").waitFor();
  await fresh.getByText(A1).first().waitFor();
  await fresh.getByRole("link", { name: "Sign in" }).click();
  await fresh.waitForURL(/\/login\?next=/);
  await emailSignIn(fresh, A1, { expect: /\/auth\/confirm-email\?token=/ });
  since = logOffset();
  await fresh.getByRole("button", { name: `Add ${A2}` }).click();
  await fresh.waitForURL(/\/settings\?emailAdded=1/);
  await fresh.getByText("Email address added").waitFor();
  assert.deepEqual(await methods(aId), [`email:${A1}`, `email:${A2}`]);

  step("every address on the account is told about the change");
  await sleep(500);
  for (const to of [A1, A2]) assert.ok(emailsTo(to, since).some((m) => m.includes("sign-in methods changed")), `notice to ${to}`);

  step("the link works once");
  await fresh.goto(confirmLink);
  await fresh.getByText("We couldn't add this address").waitFor();

  step("signing in with the second address opens the same account");
  await signOut(a);
  await emailSignIn(a, A2);
  await a.goto(`${BASE}/settings`);
  await a.locator("#sign-in").getByTestId("sign-in-method").filter({ hasText: A1 }).getByText("Primary", { exact: true }).waitFor();
  assert.ok((await sql`select last_used_at from user_identities where value = ${A2}`)[0].last_used_at);

  step("check-in reminders go to every address");
  since = logOffset();
  await a.getByRole("button", { name: "Send me a test reminder email" }).click();
  await a.getByText("Test reminder sent").waitFor();
  for (const to of [A1, A2]) assert.ok(emailsTo(to, since).some((m) => m.includes("[Test] Please confirm")), `reminder to ${to}`);

  step("your own second address can't be a trusted contact");
  await a.goto(`${BASE}/contacts/new`);
  await a.getByLabel("Name", { exact: true }).fill("Me again");
  await a.getByLabel("Email", { exact: true }).fill(A2);
  await a.getByRole("button", { name: "Add contact" }).click();
  await a.getByText("This is your own email").waitFor();

  step("making the second address primary");
  await a.goto(`${BASE}/settings`);
  const row = (text) => a.locator("#sign-in").getByTestId("sign-in-method").filter({ hasText: text });
  await row(A2).getByRole("button", { name: "Make primary" }).click();
  await a.getByText("Primary address changed").waitFor();
  assert.equal((await sql`select email from users where id = ${aId}`)[0].email, A2);
  await a.reload();
  await row(A2).getByText("Primary", { exact: true }).waitFor();
  assert.equal(await row(A2).getByRole("button", { name: "Remove" }).count(), 0, "the primary address can't be removed");

  step("removing the old address: it no longer opens this account");
  since = logOffset();
  await row(A1).getByRole("button", { name: "Remove" }).click();
  await a.getByText("Removed.").waitFor();
  assert.deepEqual(await methods(aId), [`email:${A2}`]);
  assert.ok(emailsTo(A1, since).some((m) => m.includes("was removed")), "the removed address is told too");
  const other = await newPage();
  await emailSignIn(other, A1, { expect: /\/onboarding/ });
  assert.notEqual(await userId(A1), aId);

  step("adding a phone: a WhatsApp code must be typed back");
  await a.goto(`${BASE}/settings`);
  await a.getByRole("button", { name: "Add a phone number (WhatsApp)" }).click();
  await a.getByLabel("Phone number").fill("12345");
  await a.getByRole("button", { name: "Send code on WhatsApp" }).click();
  await a.getByText("with its country code").first().waitFor();
  since = logOffset();
  await a.getByLabel("Phone number").fill(PHONE_TYPED);
  await a.getByRole("button", { name: "Send code on WhatsApp" }).click();
  await a.getByText("We sent a 6-digit code").waitFor();
  const addCode = await lastCode(PHONE, since);
  const wrong = addCode === "000000" ? "111111" : "000000";
  await a.getByLabel("Code").fill(wrong);
  await a.getByRole("button", { name: "Add this number" }).click();
  await a.getByText("That code is wrong or has expired").waitFor();
  assert.equal((await sql`select count(*)::int n from user_identities where value = ${PHONE}`)[0].n, 0);
  await a.getByLabel("Code").fill(addCode);
  await a.getByRole("button", { name: "Add this number" }).click();
  await a.getByText("was added").waitFor();
  assert.deepEqual(await methods(aId), [`email:${A2}`, `phone:${PHONE}`]);
  assert.equal((await sql`select count(*)::int n from phone_codes where code_hash like ${"%" + addCode + "%"}`)[0].n, 0, "only hashes are stored");
  await a.reload();
  await a.screenshot({ path: `${SHOTS}/sign-in-settings-2.png`, fullPage: true });

  step("another account can't add the same number");
  since = logOffset();
  await b.goto(`${BASE}/settings`);
  await b.getByRole("button", { name: "Add a phone number (WhatsApp)" }).click();
  await b.getByLabel("Phone number").fill(PHONE);
  await b.getByRole("button", { name: "Send code on WhatsApp" }).click();
  await b.getByText("used by another Loose Ends account").waitFor();
  assert.ok(!log().slice(since).includes(`to=${PHONE} `), "no code sent");

  step("signing in with the phone");
  const p = await newPage();
  await p.goto(`${BASE}/login`);
  await p.getByRole("tab", { name: "Phone (WhatsApp)" }).click();
  await p.screenshot({ path: `${SHOTS}/sign-in-login-phone.png`, fullPage: true });
  since = logOffset();
  await p.getByLabel("Phone number").fill(PHONE_TYPED);
  await p.getByRole("button", { name: "Send me a code on WhatsApp" }).click();
  await p.getByText("we sent it a 6-digit code on WhatsApp").waitFor();
  const masked = await p.locator("strong", { hasText: "•••" }).innerText();
  assert.ok(!masked.includes(digits), `the number is masked: ${masked}`);
  await p.getByLabel("Code").fill(await lastCode(PHONE, since));
  await p.getByRole("button", { name: "Sign in" }).click();
  await p.waitForURL(/\/(dashboard|onboarding)/);
  const [{ n: sessionsForA }] = await sql`select count(*)::int n from sessions where user_id = ${aId}`;
  assert.ok(sessionsForA >= 2);

  step("an unknown number gets the same answer, and no code is sent");
  const u = await newPage();
  await u.goto(`${BASE}/login`);
  await u.getByRole("tab", { name: "Phone (WhatsApp)" }).click();
  since = logOffset();
  await u.getByLabel("Phone number").fill(UNKNOWN_PHONE);
  await u.getByRole("button", { name: "Send me a code on WhatsApp" }).click();
  await u.getByText("we sent it a 6-digit code on WhatsApp").waitFor();
  await sleep(500);
  assert.ok(!log().slice(since).includes("[dev whatsapp]"), "no code for an unknown number");
  await u.getByLabel("Code").fill("123456");
  await u.getByRole("button", { name: "Sign in" }).click();
  await u.getByText("That code is wrong or has expired").waitFor();

  step("a code stops working after 5 wrong tries");
  const g = await newPage();
  await g.goto(`${BASE}/login`);
  await g.getByRole("tab", { name: "Phone (WhatsApp)" }).click();
  since = logOffset();
  await g.getByLabel("Phone number").fill(PHONE);
  await g.getByRole("button", { name: "Send me a code on WhatsApp" }).click();
  await g.getByText("we sent it a 6-digit code on WhatsApp").waitFor();
  const real = await lastCode(PHONE, since);
  const submit = () => Promise.all([g.waitForResponse((r) => r.request().method() === "POST"), g.getByRole("button", { name: "Sign in" }).click()]);
  for (let i = 0; i < 5; i++) {
    await g.getByLabel("Code").fill(String((Number(real) + 1 + i) % 1_000_000).padStart(6, "0"));
    await submit();
    await g.getByText("That code is wrong or has expired").waitFor();
  }
  assert.equal((await sql`select attempts from phone_codes where phone = ${PHONE} order by created_at desc limit 1`)[0].attempts, 5);
  await g.getByLabel("Code").fill(real);
  await submit();
  await sleep(500);
  assert.match(g.url(), /\/login/);
  assert.equal((await g.context().cookies()).some((c) => c.name === "le_session"), false);

  step("an account from before sign-in methods (no identity row yet) still signs in, and gets one");
  await sql`insert into users (email) values (${OLD})`;
  const oldId = await userId(OLD);
  assert.deepEqual(await methods(oldId), []);
  const o = await newPage();
  await emailSignIn(o, OLD);
  assert.deepEqual(await methods(oldId), [`email:${OLD}`]);

  step("the back office finds an account by any of its sign-in methods");
  const admin = await newPage();
  await sql`delete from login_tokens where email = ${ADMIN}`;
  await emailSignIn(admin, ADMIN, { expect: /\/(onboarding|dashboard|admin)/ });
  await admin.goto(`${BASE}/admin/users?q=${encodeURIComponent(PHONE)}`);
  await admin.getByRole("link", { name: A2 }).first().waitFor();
  await admin.goto(`${BASE}/admin/users/${aId}`);
  await admin.getByText("Sign-in methods", { exact: true }).waitFor();
  await admin.getByText(PHONE).first().waitFor();

  step("deleting the account deletes its sign-in methods");
  await a.goto(`${BASE}/settings`);
  await a.getByLabel(/Type "DELETE"/).fill("DELETE");
  await a.getByRole("button", { name: "Delete my account" }).click();
  await a.waitForURL(/deleted=1/);
  assert.equal((await sql`select count(*)::int n from user_identities where user_id = ${aId}`)[0].n, 0);
  assert.equal((await sql`select count(*)::int n from phone_codes where user_id = ${aId}`)[0].n, 0);
  assert.equal((await sql`select count(*)::int n from users where id = ${bId}`)[0].n, 1);

  assert.deepEqual(errors, [], "no page errors or CSP violations");
  console.log("\n✅ SIGN-IN METHODS E2E PASSED");
} catch (err) {
  console.error("\n❌ FAILED:", err);
  process.exitCode = 1;
} finally {
  await browser.close();
  await sql.end();
}
