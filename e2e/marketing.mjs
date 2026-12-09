// End-to-end test of back office → Marketing: campaigns, ads and their tracking links, anonymous visit counting, sign-up
// attribution, spend and the advice per ad. Runs against a production build whose emails go to its log; the server
// must have ADMIN_EMAILS=admin@example.com. Usage:
//   SERVER_LOG=/tmp/server.log BASE_URL=http://localhost:3000 DATABASE_URL=... node e2e/marketing.mjs
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright"); // uses the globally installed Playwright (NODE_PATH)
import { readFileSync, mkdirSync, statSync } from "node:fs";
import postgres from "postgres";
import assert from "node:assert/strict";

const BASE = process.env.BASE_URL || "http://localhost:3000";
const LOG = process.env.SERVER_LOG || "/tmp/server.log";
const SHOTS = process.env.SHOTS || "/tmp/shots";
const ADMIN = "admin@example.com";
mkdirSync(SHOTS, { recursive: true });
const sql = postgres(process.env.DATABASE_URL);
const run = Date.now();
const KEY = `e2e-${run}-investors-test`;
const STRAY = `e2e-${run}-unregistered`;
const visitor = `visitor+${run}@example.com`;
const logStart = statSync(LOG).size;
const step = (s) => console.log("•", s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function lastLink(to, pathPart) {
  for (let i = 0; i < 20; i++) {
    const blocks = readFileSync(LOG).subarray(logStart).toString("utf8").split("📧 [dev email]").filter((b) => b.includes(`to=${to} `));
    const links = blocks.flatMap((b) => b.match(new RegExp(`${BASE}${pathPart}[^\\s]+`, "g")) ?? []);
    if (links.length) return links.at(-1);
    await sleep(250);
  }
  throw new Error(`no ${pathPart} email for ${to}`);
}

async function finishSignIn(page, email) {
  await page.getByLabel("Email address").fill(email);
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  await page.getByText("Check your email").waitFor();
  await page.goto(await lastLink(email, "/auth/verify"));
  await page.getByRole("button", { name: "Continue" }).click();
  await page.waitForURL(/\/(onboarding|dashboard)/);
}

const visits = async (where = sql`campaign = ${KEY}`) => (await sql`select coalesce(sum(count), 0)::int n from landing_visits where ${where}`)[0].n;
async function waitFor(fn, expected, what) {
  let got;
  for (let i = 0; i < 40; i++) {
    got = await fn();
    if (got === expected) return;
    await sleep(250);
  }
  assert.equal(got, expected, what);
}

const browser = await chromium.launch();
// Headless Chrome announces itself, and the visit counter ignores it like any bot: visitors here look like a normal browser.
const HUMAN = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";
const errors = [];
const watch = (page) => {
  page.on("console", (m) => /Content Security Policy/i.test(m.text()) && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(`${page.url()}: ${e}`));
  page.on("dialog", (d) => d.accept());
};
const adminCtx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const page = await adminCtx.newPage();
watch(page);
const shot = (name) => page.screenshot({ path: `${SHOTS}/marketing-${name}.png`, fullPage: true });

await sql`delete from login_tokens where email = ${ADMIN}`;
await sql`delete from rate_limits`;

try {
  step("visitors can't see the Marketing pages");
  assert.equal((await fetch(`${BASE}/admin/marketing`, { redirect: "manual" })).status, 404);
  assert.equal((await fetch(`${BASE}/admin/marketing/guide`, { redirect: "manual" })).status, 404);

  step("an admin opens Marketing and the guide");
  await page.goto(`${BASE}/login`);
  await finishSignIn(page, ADMIN);
  await page.goto(`${BASE}/admin`);
  await page.getByRole("link", { name: "Marketing", exact: true }).click();
  await page.getByRole("heading", { name: "Marketing" }).waitFor();
  await page.getByRole("link", { name: "How to run a campaign" }).click();
  await page.getByRole("heading", { name: "How to run a campaign" }).waitFor();
  for (const s of ["Decide the goal and the budget", "Every week: enter spend, read the results", "When something looks wrong"]) await page.getByText(s).first().waitFor();
  await page.getByText("/for/investors/b", { exact: true }).waitFor();
  await shot("01-guide");

  step("creating a campaign: mistakes are explained and what was typed stays");
  await page.goto(`${BASE}/admin/marketing/new`);
  await page.getByLabel("Name", { exact: true }).fill("E2E investors test");
  await page.getByLabel("Tracking name (utm_campaign)").fill(KEY.toUpperCase());
  await page.getByLabel("Total budget").fill("abc");
  await page.getByRole("button", { name: "Create campaign" }).click();
  await page.getByText("The budget should be an amount").waitFor();
  assert.equal(await page.getByLabel("Name", { exact: true }).inputValue(), "E2E investors test");
  await page.getByLabel("Total budget").fill("1,000");
  await page.getByRole("button", { name: "Create campaign" }).click();
  await page.waitForURL(/\/admin\/marketing\/[0-9a-f-]{36}\?created=1/);
  const campaignId = page.url().match(/marketing\/([0-9a-f-]{36})/)[1];
  const [c] = await sql`select * from campaigns where id = ${campaignId}`;
  assert.equal(c.utm_campaign, KEY, "tracking name is lowercased");
  assert.equal(c.budget_cents, 100000);
  await page.getByText("Add the first ad below").waitFor();

  step("the same tracking name can't be used twice");
  await page.goto(`${BASE}/admin/marketing/new`);
  await page.getByLabel("Name", { exact: true }).fill("Duplicate");
  await page.getByLabel("Tracking name (utm_campaign)").fill(KEY);
  await page.getByRole("button", { name: "Create campaign" }).click();
  await page.getByText(`Another campaign already uses "${KEY}"`).waitFor();

  step("adding ads suggests their names and builds the tracking links");
  await page.goto(`${BASE}/admin/marketing/${campaignId}`);
  await page.getByLabel("Platform (utm_source)").fill("reddit");
  await page.getByLabel("Landing design").selectOption("b");
  await page.getByLabel("Where it runs (short)").fill("personalfinance");
  assert.equal(await page.getByLabel("Ad name (utm_content)").getAttribute("placeholder"), "reddit-b-personalfinance");
  await page.getByText(`/for/investors/b?utm_source=reddit&utm_medium=paid&utm_campaign=${KEY}&utm_content=reddit-b-personalfinance`).waitFor();
  await page.getByRole("button", { name: "Add ad" }).click();
  await page.getByText('Added "reddit-b-personalfinance"').waitFor();
  await page.getByLabel("Platform (utm_source)").fill("google");
  await page.getByLabel("Landing design").selectOption("a");
  await page.getByLabel("Where it runs (short)").fill("search");
  await page.getByRole("button", { name: "Add ad" }).click();
  await page.getByText('Added "google-a-search"').waitFor();
  await page.getByLabel("Platform (utm_source)").fill("google");
  await page.getByLabel("Landing design").selectOption("a");
  await page.getByLabel("Where it runs (short)").fill("search");
  await page.getByRole("button", { name: "Add ad" }).click();
  await page.getByText('already has an ad called "google-a-search"').waitFor();
  await page.reload();
  const links = await page.getByTestId("ad-link").allTextContents();
  assert.equal(links.length, 2);
  const redditLink = links.find((l) => l.includes("reddit-b-personalfinance"));
  assert.ok(redditLink.startsWith(`${BASE}/for/investors/b?`));

  step("the copy button copies the link");
  await adminCtx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: BASE });
  await page.getByRole("button", { name: "Copy link" }).first().click();
  await page.getByRole("button", { name: "Copied ✓" }).waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), redditLink);

  step("a visit through an ad link is counted once per tab, anonymously");
  const visitorCtx = await browser.newContext({ userAgent: HUMAN });
  const v = await visitorCtx.newPage();
  watch(v);
  await v.goto(redditLink);
  await waitFor(() => visits(), 1, "first visit counted");
  await v.reload();
  await sleep(1500);
  assert.equal(await visits(), 1, "a reload in the same tab isn't counted again");
  const other = await (await browser.newContext({ userAgent: HUMAN })).newPage();
  await other.goto(redditLink);
  await waitFor(() => visits(), 2, "a second visitor counted");
  const [row] = await sql`select * from landing_visits where campaign = ${KEY}`;
  assert.deepEqual(
    { audience: row.audience, variant: row.variant, source: row.source, medium: row.medium, content: row.content },
    { audience: "investors", variant: "b", source: "reddit", medium: "paid", content: "reddit-b-personalfinance" },
  );
  assert.deepEqual(Object.keys(row).sort(), ["audience", "campaign", "content", "count", "day", "medium", "source", "variant"], "nothing about the visitor is stored");

  step("the visitor signs up from the ad: the account carries the campaign");
  // Ad → homepage → sign-in, carrying the link's values all the way.
  await v.getByRole("link", { name: "Back up my accounts" }).click();
  await v.waitForURL(new RegExp(`/\\?from=investors&.*utm_campaign=${KEY}`));
  await v.locator(`a[href^="/login?"][href*="${KEY}"]`).first().click();
  await v.waitForURL(/\/login\?/);
  assert.match(v.url(), new RegExp(`utm_campaign=${KEY}`));
  await finishSignIn(v, visitor);
  const [u] = await sql`select * from users where email = ${visitor}`;
  assert.equal(u.signup_source, "investors");
  assert.match(u.signup_campaign, new RegExp(`utm_campaign=${KEY}&utm_content=reddit-b-personalfinance`));
  // Activation: one vault item and one trusted contact.
  await sql`insert into recipients (user_id, name, email) values (${u.id}, 'Cora', ${`cora+${run}@example.com`})`;
  await sql`insert into items (user_id, kind, payload) values (${u.id}, 'note', 'v2.x.y.z')`;

  step("typos and unregistered campaigns show up instead of disappearing");
  await other.goto(redditLink.replace("utm_content=reddit-b-personalfinance", "utm_content=reddit-b-typo"));
  await waitFor(() => visits(sql`campaign = ${KEY} and content = 'reddit-b-typo'`), 1, "typo'd ad name counted");
  await other.goto(`${BASE}/for/investors/c?utm_source=meta&utm_medium=paid&utm_campaign=${STRAY}&utm_content=x`);
  await waitFor(() => visits(sql`campaign = ${STRAY}`), 1, "unregistered campaign visit counted");

  step("spend is entered per ad; costs and advice follow");
  await page.reload();
  await page.getByLabel("Spent on").selectOption({ label: "reddit-b-personalfinance (reddit)" });
  await page.getByLabel("Amount", { exact: true }).fill("45");
  await page.getByLabel("Note (optional)").fill("week 1");
  await page.getByRole("button", { name: "Save spend" }).click();
  await page.getByText("Spend saved").waitFor();
  assert.equal(await page.getByLabel("Amount", { exact: true }).inputValue(), "", "the form clears after saving");
  await page.getByLabel("Spent on").selectOption({ label: "google-a-search (google)" });
  await page.getByLabel("Amount", { exact: true }).fill("40.00");
  await page.getByRole("button", { name: "Save spend" }).click();
  await page.getByText("Spend saved").waitFor();
  await page.reload();
  await page.getByText("$45 per activated user.").first().waitFor();
  await page.getByText("Pause: $40 spent, no sign-ups.").first().waitFor();
  await page.getByText("not registered").first().waitFor(); // the typo'd utm_content
  const stats = await page.locator("main").innerText();
  assert.match(stats, /Spent\s*\$85\s*of \$1,000/i);
  assert.match(stats, /Sign-ups\s*1\b/i);
  assert.match(stats, /Activated\s*1\b/i);
  assert.match(stats, /Per activated\s*\$85/i);
  await page.getByText("An ad has spent enough with no sign-ups").waitFor();
  await shot("02-campaign");

  step("the campaign list, the overview and the unregistered names");
  await page.goto(`${BASE}/admin/marketing`);
  await page.getByRole("link", { name: "E2E investors test" }).waitFor();
  await page.getByText(STRAY).waitFor();
  await shot("03-list");
  await page.goto(`${BASE}/admin`);
  await page.getByText("Campaign sign-ups, 30 d").waitFor();

  step("ads can be marked paused; spend entries deleted");
  await page.goto(`${BASE}/admin/marketing/${campaignId}`);
  await page.getByRole("button", { name: "Mark paused" }).nth(1).click();
  await page.getByRole("button", { name: "Resume" }).waitFor();
  assert.equal((await sql`select paused from campaign_ads where campaign_id = ${campaignId} and content = 'google-a-search'`)[0].paused, true);
  await page.getByRole("button", { name: "Delete", exact: true }).first().click();
  await page.waitForLoadState("networkidle");
  assert.equal((await sql`select count(*)::int n from campaign_spend where campaign_id = ${campaignId}`)[0].n, 1);

  step("the beacon endpoint refuses other sites and unknown pages");
  const beacon = (body, headers = {}) => fetch(`${BASE}/api/visit`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", ...headers } });
  assert.equal((await beacon({ audience: "investors", variant: "b" }, { origin: "https://evil.example", "sec-fetch-site": "cross-site" })).status, 403);
  assert.equal((await beacon({ audience: "nope", variant: "a" })).status, 400);
  assert.equal((await beacon({ audience: "investors", variant: "z" })).status, 400);
  assert.equal((await beacon({ audience: "investors", variant: "a", campaign: STRAY }, { "user-agent": "Googlebot/2.1" })).status, 204);
  assert.equal(await visits(sql`campaign = ${STRAY}`), 1, "bots aren't counted");

  step("editing and deleting a campaign; every change is audited");
  await page.goto(`${BASE}/admin/marketing/${campaignId}/edit`);
  await page.getByLabel("Notes").fill("Reddit worked; Google didn't.");
  await page.getByRole("button", { name: "Save" }).click();
  await page.waitForURL(/\?saved=1/);
  await page.getByText("Reddit worked; Google didn't.").waitFor();
  const actions = (await sql`select action from admin_audit where admin_email = ${ADMIN} and action like 'marketing.%' and at > now() - interval '10 minutes'`).map((r) => r.action);
  for (const a of ["marketing.create_campaign", "marketing.add_ad", "marketing.add_spend", "marketing.pause_ad", "marketing.delete_spend", "marketing.update_campaign"]) assert.ok(actions.includes(a), a);
  await page.goto(`${BASE}/admin/marketing/${campaignId}/edit`);
  await page.getByRole("button", { name: "Delete campaign" }).click();
  await page.waitForURL("**/admin/marketing?deleted=1");
  assert.equal((await sql`select count(*)::int n from campaign_ads where campaign_id = ${campaignId}`)[0].n, 0);

  step("no page errors or Content-Security-Policy violations");
  assert.deepEqual(errors, []);
  console.log("\n✅ ALL MARKETING CHECKS PASSED");
} finally {
  await sql`delete from users where email = ${visitor}`;
  await sql`delete from landing_visits where campaign like ${`e2e-${run}-%`}`;
  await sql`delete from campaigns where utm_campaign like ${`e2e-${run}-%`}`;
  await browser.close();
  await sql.end();
}
