/**
 * Abuse limits. Per-person and per-network limits run in parallel with everything else (each test has its own account
 * and network address). Site-wide daily budgets are shared by everyone, so those tests are @global: they run last, one
 * at a time. The runner raises the site-wide budgets to 100,000 so other tests never reach them; these tests set the
 * counters next to whatever limit is configured.
 */
import { createHash } from "node:crypto";
import type { Page } from "@playwright/test";
import type { Sql } from "postgres";
import { test, expect, uniqueEmail, uniquePhone, ADMIN_EMAIL, BASE } from "../support/fixtures";

const DAY = 86_400;
const HOUR = 3_600;
const SIGNIN_LIMIT = 100_000; // SIGNIN_EMAILS_PER_DAY in e2e/run.mjs
const USER_LIMIT = 100_000; // USER_EMAILS_PER_DAY
const PHONE_LIMIT = 100_000; // PHONE_CODES_PER_DAY
const EVENTS_LIMIT = 1_000_000; // EVENTS_PER_DAY

const windowStart = (seconds: number) => new Date(Math.floor(Date.now() / (seconds * 1000)) * seconds * 1000);
const setCounter = (sql: Sql, key: string, seconds: number, count: number) =>
  sql`insert into rate_limits (key, window_start, count) values (${key}, ${windowStart(seconds)}, ${count})
      on conflict (key, window_start) do update set count = excluded.count`;
const counter = async (sql: Sql, key: string, seconds: number) =>
  ((await sql`select count from rate_limits where key = ${key} and window_start = ${windowStart(seconds)}`)[0]?.count ?? 0) as number;
/** The app's key for a network address (a hash with the run's secret), as in src/lib/rate-limit.ts. */
const ipKey = (ip: string) => createHash("sha256").update(`ip:${process.env.E2E_ENCRYPTION_KEY}:${ip}`).digest("hex").slice(0, 32);

async function requestLink(page: Page, email: string, expectText: string | RegExp) {
  await page.goto("/login");
  await page.getByLabel("Email address").fill(email);
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  await expect(page.getByText(expectText).first()).toBeVisible();
}
async function requestCode(page: Page, phone: string, expectText: string) {
  await page.goto("/login");
  await page.getByRole("tab", { name: "Phone (WhatsApp)" }).click();
  await page.getByLabel("Phone number").fill(phone);
  await page.getByRole("button", { name: "Send me a code on WhatsApp" }).click();
  await expect(page.getByText(expectText).first()).toBeVisible();
}
const testReminder = (page: Page) => page.getByRole("button", { name: "Send me a test reminder email" }).click();

test.describe("limits per person and network", () => {
  test("sign-in emails: 10 a day per address, 60 a day per network", async ({ page, ip, fakes, sql }) => {
    const a = uniqueEmail("a");
    await setCounter(sql, `login:email_day:${a}`, DAY, 10);
    await requestLink(page, a, "We've sent this address a lot of sign-in emails today");
    await setCounter(sql, `login:ip_day:${ipKey(ip)}`, DAY, 60);
    const b = uniqueEmail("b");
    await requestLink(page, b, "Too many sign-in requests from your network today");
    await page.waitForTimeout(500);
    expect([...(await fakes.emails(a)), ...(await fakes.emails(b))]).toHaveLength(0);
  });

  test("emails a person triggers: 30 a day free, 100 subscribed, 150 per network, each address counts", async ({ page, account, ip, fakes, sql }) => {
    const acc = await account();
    const second = uniqueEmail("second");
    await setCounter(sql, `mail:user:${acc.id}`, DAY, 30);
    await page.goto("/settings");
    let mark = await fakes.mark(ADMIN_EMAIL);
    await testReminder(page);
    await expect(page.getByText("You've reached today's limit of 30 emails")).toBeVisible();
    const alert = await fakes.waitForEmail(ADMIN_EMAIL, { after: mark, subject: /An account hit its email limit/ });
    expect(alert.text).toContain(`/admin/users/${acc.id}`);
    expect(await fakes.emailsMatching(acc.email, /\[Test\]/)).toHaveLength(0);

    await sql`update users set billing_status = 'active' where id = ${acc.id}`;
    await page.reload();
    await testReminder(page);
    await expect(page.getByText("Test reminder sent")).toBeVisible();
    await sql`update users set billing_status = 'none' where id = ${acc.id}`;

    await setCounter(sql, `mail:user:${acc.id}`, DAY, 0);
    await setCounter(sql, `mail:ip:${ipKey(ip)}`, DAY, 150);
    await page.reload();
    mark = await fakes.mark(acc.email);
    await testReminder(page);
    await expect(page.getByText("A lot of emails have been sent from your network today")).toBeVisible();
    expect(await fakes.mark(acc.email)).toBe(mark);
    await setCounter(sql, `mail:ip:${ipKey(ip)}`, DAY, 0);
    await setCounter(sql, `mail:user:${acc.id}`, DAY, 0); // the refused try above counted against the account too

    // A test reminder goes to every address, and each counts.
    await sql`insert into user_identities (user_id, kind, value) values (${acc.id}, 'email', ${second})`;
    await page.reload();
    await testReminder(page);
    await expect(page.getByText("Test reminder sent")).toBeVisible();
    expect(await counter(sql, `mail:user:${acc.id}`, DAY)).toBe(2);
  });

  test("sign-in method changes: 10 a day, and nothing changes or is sent past it", async ({ page, account, fakes, sql }) => {
    const acc = await account();
    const second = uniqueEmail("second");
    await sql`insert into user_identities (user_id, kind, value) values (${acc.id}, 'email', ${second})`;
    await setCounter(sql, `identity:change:${acc.id}`, DAY, 10);
    await page.goto("/settings");
    const marks = [await fakes.mark(acc.email), await fakes.mark(second)];
    await page.locator("#sign-in").getByTestId("sign-in-method").filter({ hasText: second }).getByRole("button", { name: "Make primary" }).click();
    await expect(page.getByText("You've changed your sign-in methods a lot today")).toBeVisible();
    expect((await sql`select email from users where id = ${acc.id}`)[0].email).toBe(acc.email);
    expect([await fakes.mark(acc.email), await fakes.mark(second)]).toEqual(marks);
  });

  test("changes: 300 an hour per account, then saves wait; checking in is never limited", async ({ page, account, sql }) => {
    const acc = await account({ name: "Before" });
    await setCounter(sql, `write:user:${acc.id}`, HOUR, 300);
    await page.goto("/settings");
    await page.getByLabel("Your full name").fill("Throttled Name");
    await page.locator("form", { has: page.getByLabel("Your full name") }).getByRole("button", { name: "Save" }).click();
    await expect(page.getByText("You've made a lot of changes in the last hour")).toBeVisible();
    expect((await sql`select name from users where id = ${acc.id}`)[0].name).toBe("Before");
    await page.goto("/contacts/new");
    await page.getByLabel("Name", { exact: true }).fill("Busy Contact");
    await page.getByLabel("Email", { exact: true }).fill(uniqueEmail("busy"));
    await page.getByRole("button", { name: "Add contact" }).click();
    await expect(page.getByText("You've made a lot of changes in the last hour")).toBeVisible();
    expect((await sql`select count(*)::int n from recipients where user_id = ${acc.id}`)[0].n).toBe(0);

    await sql`update users set last_check_in_at = now() - interval '5 days' where id = ${acc.id}`;
    await page.goto("/dashboard"); // opening the app checks you in
    await expect.poll(async () => (await sql`select last_check_in_at > now() - interval '1 minute' as ok from users where id = ${acc.id}`)[0].ok).toBe(true);
  });

  test("the guided setup can't be used to get past the 500-item limit", async ({ page, account, sql }) => {
    const acc = await account({ onboarded: false });
    await sql`insert into items (user_id, kind, payload) select ${acc.id}, 'note', 'placeholder' from generate_series(1, 499)`;
    await page.goto("/onboarding");
    await page.getByLabel("Your name").fill("Olga Example");
    await page.getByLabel("Message", { exact: true }).fill("Hello.");
    await page.getByRole("button", { name: "+ Netflix" }).click();
    await page.getByRole("region", { name: "Write it down" }).getByRole("button", { name: "Continue" }).click();
    await expect(page.getByText("You can store up to 500 items.")).toBeVisible();
    expect((await sql`select count(*)::int n from items where user_id = ${acc.id}`)[0].n).toBe(499);
  });

  test("the back office shows a person's use of their limit", async ({ account, admin, sql }) => {
    const acc = await account();
    await setCounter(sql, `mail:user:${acc.id}`, DAY, 12);
    const { page: a } = await admin();
    await a.goto(`/admin/users/${acc.id}`);
    await expect(a.getByText("Emails they triggered today")).toBeVisible();
    await expect(a.getByText("12 of 30")).toBeVisible();
    await a.goto("/admin/system");
    await expect(a.getByText("Most emails triggered today")).toBeVisible();
  });
});

test.describe("site-wide limits @global", () => {
  test("sign-in emails: admins told at 80%, then at the limit nothing goes out and they're told once", async ({ page, fakes, sql }) => {
    const [c, d, e] = [uniqueEmail("c"), uniqueEmail("d"), uniqueEmail("e")];
    let mark = await fakes.mark(ADMIN_EMAIL);
    await setCounter(sql, "budget:email:signin", DAY, SIGNIN_LIMIT * 0.8 - 1);
    await requestLink(page, c, "Check your email");
    await fakes.waitForEmail(c, { subject: /sign-in link/ });
    await fakes.waitForEmail(ADMIN_EMAIL, { after: mark, subject: "Sign-in emails: 80% of today's limit used" });

    mark = await fakes.mark(ADMIN_EMAIL);
    await setCounter(sql, "budget:email:signin", DAY, SIGNIN_LIMIT);
    await requestLink(page, d, "Sign-in emails are paused for today");
    const reached = await fakes.waitForEmail(ADMIN_EMAIL, { after: mark, subject: "Sign-in emails: daily limit reached" });
    expect(reached.text).toContain("SIGNIN_EMAILS_PER_DAY"); // the alert names the variable that raises it
    await requestLink(page, e, "Sign-in emails are paused for today");
    await page.waitForTimeout(1000);
    expect([...(await fakes.emails(d)), ...(await fakes.emails(e))]).toHaveLength(0);
    expect(await fakes.emailsMatching(ADMIN_EMAIL, /limit/, mark)).toHaveLength(1); // one alert per limit an hour
    await setCounter(sql, "budget:email:signin", DAY, 0);
  });

  test("emails people trigger stop at the site-wide limit", async ({ page, account, fakes, sql }) => {
    const acc = await account();
    await setCounter(sql, "budget:email:user", DAY, USER_LIMIT);
    const mark = await fakes.mark(ADMIN_EMAIL);
    await page.goto("/settings");
    await testReminder(page);
    await expect(page.getByText("These emails are paused for today because of unusual activity")).toBeVisible();
    await fakes.waitForEmail(ADMIN_EMAIL, { after: mark, subject: "Emails people trigger (contacts, test reminders, confirmations): daily limit reached" });
    expect(await fakes.emailsMatching(acc.email, /\[Test\]/)).toHaveLength(0);
    await setCounter(sql, "budget:email:user", DAY, 0);
  });

  test("WhatsApp codes: at the limit none go out, for known and unknown numbers alike; below it only known numbers cost", async ({ account, newPage, fakes, sql }) => {
    const acc = await account();
    const phone = uniquePhone();
    const unknown = uniquePhone();
    await sql`insert into user_identities (user_id, kind, value) values (${acc.id}, 'phone', ${phone})`;
    const p = await newPage();
    const mark = await fakes.mark(ADMIN_EMAIL);
    await setCounter(sql, "budget:phone_codes", DAY, PHONE_LIMIT);
    await requestCode(p, unknown, "We can't send a code to this number right now");
    await requestCode(p, phone, "We can't send a code to this number right now");
    await fakes.waitForEmail(ADMIN_EMAIL, { after: mark, subject: "WhatsApp codes: daily limit reached" });
    expect(await fakes.messages(phone)).toHaveLength(0);

    await setCounter(sql, "budget:phone_codes", DAY, 0);
    await requestCode(p, phone, "we sent it a 6-digit code on WhatsApp");
    await fakes.waitForCode(phone);
    expect(await counter(sql, "budget:phone_codes", DAY)).toBe(1);
    await requestCode(p, unknown, "we sent it a 6-digit code on WhatsApp");
    expect(await counter(sql, "budget:phone_codes", DAY)).toBe(1); // an unknown number costs nothing
  });

  test("event log: past its daily rows only the daily job's records are kept, with one marker", async ({ page, cron, fakes, sql }) => {
    const [{ t0 }] = await sql`select now() as t0`;
    const mark = await fakes.mark(ADMIN_EMAIL);
    await setCounter(sql, "budget:events", DAY, EVENTS_LIMIT);
    for (const n of [1, 2]) {
      await page.goto(`/auth/verify?token=not-a-real-token-${n}`); // recorded as auth.bad_link, normally
      await expect(page.getByText("This link has expired")).toBeVisible();
    }
    await cron();
    const since = async (name: string) => (await sql`select count(*)::int n from app_events where at >= ${t0} and name = ${name}`)[0].n;
    await expect.poll(() => since("cron.run")).toBeGreaterThanOrEqual(1);
    expect(await since("auth.bad_link")).toBe(0);
    expect(await since("events.capped")).toBe(1);
    await fakes.waitForEmail(ADMIN_EMAIL, { after: mark, subject: "Event log rows: daily limit reached" });
    await setCounter(sql, "budget:events", DAY, 0);
  });

  test("landing visits: past 300 new tracking combinations a day, visits still count, without them", async ({ sql }) => {
    const run = Date.now().toString(36);
    const beacon = (campaign: string) =>
      fetch(`${BASE}/api/visit`, { method: "POST", body: JSON.stringify({ audience: "investors", variant: "a", campaign }), headers: { "content-type": "application/json", "x-real-ip": "10.253.0.1" } });
    const plain = async () =>
      (await sql`select coalesce(sum(count), 0)::int n from landing_visits where day = (now() at time zone 'UTC')::date and audience = 'investors'
                 and variant = 'a' and source = '' and medium = '' and campaign = '' and content = ''`)[0].n as number;
    const before = await plain();
    await setCounter(sql, "visit:new_rows", DAY, 300);
    expect((await beacon(`capped-${run}`)).status).toBe(204);
    expect((await sql`select count(*)::int n from landing_visits where campaign = ${`capped-${run}`}`)[0].n).toBe(0);
    expect(await plain()).toBe(before + 1);
    await setCounter(sql, "visit:new_rows", DAY, 0);
    expect((await beacon(`fresh-${run}`)).status).toBe(204);
    expect((await sql`select count(*)::int n from landing_visits where campaign = ${`fresh-${run}`}`)[0].n).toBe(1);
  });

  test("the back office shows every daily limit, and can reset the counters", async ({ admin, sql }) => {
    await setCounter(sql, "budget:email:signin", DAY, 450);
    const { page: a } = await admin();
    await a.goto("/admin/system");
    await expect(a.getByRole("heading", { name: "Daily limits" })).toBeVisible();
    for (const label of ["Sign-in emails", "Emails people trigger", "System emails (alert above)", "WhatsApp codes", "Event log rows"]) {
      await expect(a.getByRole("cell", { name: label, exact: true })).toBeVisible();
    }
    await expect(a.getByText("SIGNIN_EMAILS_PER_DAY")).toBeVisible();
    await a.getByRole("button", { name: "Reset all counters" }).click();
    await expect(a.getByText(/Cleared \d+ rate-limit counters/)).toBeVisible();
    expect(await counter(sql, "budget:email:signin", DAY)).toBe(0);
  });
});
