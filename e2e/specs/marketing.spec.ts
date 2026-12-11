import type { Sql } from "postgres";
import { test, expect, uniqueEmail, BASE, ADMIN_EMAIL } from "../support/fixtures";

const visits = async (sql: Sql, campaign: string, content?: string) =>
  (await sql`select coalesce(sum(count), 0)::int n from landing_visits where campaign = ${campaign} ${content ? sql`and content = ${content}` : sql``}`)[0].n as number;

test.describe("marketing campaigns", () => {
  test("a whole campaign: create, ads and links, visits and sign-ups, spend and advice, pause, edit, delete", async ({ admin, newPage, signIn, sql, request }) => {
    const run = Date.now().toString(36);
    const KEY = `e2e-${run}-investors`;
    const STRAY = `e2e-${run}-unregistered`;
    expect((await request.get("/admin/marketing", { maxRedirects: 0 })).status()).toBe(404);

    const { page } = await admin();
    await page.goto("/admin");
    await page.getByRole("link", { name: "Marketing", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Marketing" })).toBeVisible();
    await page.getByRole("link", { name: "How to run a campaign" }).click();
    await expect(page.getByRole("heading", { name: "How to run a campaign" })).toBeVisible();
    await expect(page.getByText("/for/investors/b", { exact: true })).toBeVisible();

    // Creating: mistakes are explained, and what was typed stays.
    await page.goto("/admin/marketing/new");
    await page.getByLabel("Name", { exact: true }).fill("E2E investors test");
    await page.getByLabel("Tracking name (utm_campaign)").fill(KEY.toUpperCase());
    await page.getByLabel("Total budget").fill("abc");
    await page.getByRole("button", { name: "Create campaign" }).click();
    await expect(page.getByText("The budget should be an amount")).toBeVisible();
    await expect(page.getByLabel("Name", { exact: true })).toHaveValue("E2E investors test");
    await page.getByLabel("Total budget").fill("1,000");
    await page.getByRole("button", { name: "Create campaign" }).click();
    await page.waitForURL(/\/admin\/marketing\/[0-9a-f-]{36}\?created=1/);
    const campaignId = page.url().match(/marketing\/([0-9a-f-]{36})/)![1];
    const [c] = await sql`select utm_campaign, budget_cents from campaigns where id = ${campaignId}`;
    expect(c).toEqual({ utm_campaign: KEY, budget_cents: 100000 });
    await expect(page.getByText("Add the first ad below")).toBeVisible();

    await page.goto("/admin/marketing/new");
    await page.getByLabel("Name", { exact: true }).fill("Duplicate");
    await page.getByLabel("Tracking name (utm_campaign)").fill(KEY);
    await page.getByRole("button", { name: "Create campaign" }).click();
    await expect(page.getByText(`Another campaign already uses "${KEY}"`)).toBeVisible();

    // Ads: names are suggested and tracking links built.
    await page.goto(`/admin/marketing/${campaignId}`);
    const addAd = async (source: string, design: string, where: string) => {
      await page.getByLabel("Platform (utm_source)").fill(source);
      await page.getByLabel("Landing design").selectOption(design);
      await page.getByLabel("Where it runs (short)").fill(where);
      await page.getByRole("button", { name: "Add ad" }).click();
    };
    await page.getByLabel("Platform (utm_source)").fill("reddit");
    await page.getByLabel("Landing design").selectOption("b");
    await page.getByLabel("Where it runs (short)").fill("personalfinance");
    await expect(page.getByLabel("Ad name (utm_content)")).toHaveAttribute("placeholder", "reddit-b-personalfinance");
    await expect(page.getByText(`/for/investors/b?utm_source=reddit&utm_medium=paid&utm_campaign=${KEY}&utm_content=reddit-b-personalfinance`)).toBeVisible();
    await page.getByRole("button", { name: "Add ad" }).click();
    await expect(page.getByText('Added "reddit-b-personalfinance"')).toBeVisible();
    await addAd("google", "a", "search");
    await expect(page.getByText('Added "google-a-search"')).toBeVisible();
    await addAd("google", "a", "search");
    await expect(page.getByText('already has an ad called "google-a-search"')).toBeVisible();
    await page.reload();
    const links = await page.getByTestId("ad-link").allTextContents();
    expect(links).toHaveLength(2);
    const adLink = links.find((l) => l.includes("reddit-b-personalfinance"))!;
    expect(adLink.startsWith(`${BASE}/for/investors/b?`)).toBe(true);

    await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: BASE });
    await page.getByRole("button", { name: "Copy link" }).first().click();
    await expect(page.getByRole("button", { name: "Copied ✓" })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(adLink);

    // A visit is counted once per tab, and nothing about the visitor is kept.
    const v = await newPage();
    await v.goto(adLink);
    await expect.poll(() => visits(sql, KEY), { message: "first visit counted" }).toBe(1);
    await v.reload();
    await v.waitForTimeout(1500);
    expect(await visits(sql, KEY)).toBe(1);
    const other = await newPage();
    await other.goto(adLink);
    await expect.poll(() => visits(sql, KEY), { message: "second visitor counted" }).toBe(2);
    const [row] = await sql`select * from landing_visits where campaign = ${KEY}`;
    expect(Object.keys(row).sort()).toEqual(["audience", "campaign", "content", "count", "day", "medium", "source", "variant"]);
    expect(row).toMatchObject({ audience: "investors", variant: "b", source: "reddit", medium: "paid", content: "reddit-b-personalfinance" });

    // The visitor signs up from the ad: the account remembers which one.
    const visitor = uniqueEmail("visitor");
    await v.getByRole("link", { name: "Back up my accounts" }).click();
    await v.waitForURL(new RegExp(`/\\?from=investors&.*utm_campaign=${KEY}`));
    await v.locator(`a[href^="/login?"][href*="${KEY}"]`).first().click();
    await v.waitForURL(/\/login\?/);
    expect(v.url()).toContain(`utm_campaign=${KEY}`);
    await signIn(v, visitor, { expectUrl: /\/onboarding/ });
    const [u] = await sql`select id, signup_source, signup_campaign from users where email = ${visitor}`;
    expect(u.signup_source).toBe("investors");
    expect(u.signup_campaign).toMatch(new RegExp(`utm_campaign=${KEY}&utm_content=reddit-b-personalfinance`));
    await sql`insert into recipients (user_id, name, email) values (${u.id}, 'Cora', ${uniqueEmail("cora")})`;
    await sql`insert into items (user_id, kind, payload) values (${u.id}, 'note', 'v2.x.y.z')`; // activated: an item and a contact

    // Typos and unregistered campaigns are counted where they can be seen.
    await other.goto(adLink.replace("utm_content=reddit-b-personalfinance", "utm_content=reddit-b-typo"));
    await expect.poll(() => visits(sql, KEY, "reddit-b-typo")).toBe(1);
    await other.goto(`/for/investors/c?utm_source=meta&utm_medium=paid&utm_campaign=${STRAY}&utm_content=x`);
    await expect.poll(() => visits(sql, STRAY)).toBe(1);

    // Spend per ad; costs and advice follow.
    await page.reload();
    await page.getByLabel("Spent on").selectOption({ label: "reddit-b-personalfinance (reddit)" });
    await page.getByLabel("Amount", { exact: true }).fill("45");
    await page.getByLabel("Note (optional)").fill("week 1");
    await page.getByRole("button", { name: "Save spend" }).click();
    await expect(page.getByText("Spend saved")).toBeVisible();
    await expect(page.getByLabel("Amount", { exact: true })).toHaveValue("");
    await page.getByLabel("Spent on").selectOption({ label: "google-a-search (google)" });
    await page.getByLabel("Amount", { exact: true }).fill("40.00");
    await page.getByRole("button", { name: "Save spend" }).click();
    await expect(page.getByText("Spend saved")).toBeVisible();
    await page.reload();
    await expect(page.getByText("$45 per activated user.").first()).toBeVisible();
    await expect(page.getByText("Pause: $40 spent, no sign-ups.").first()).toBeVisible();
    await expect(page.getByText("not registered").first()).toBeVisible();
    await expect(page.getByText("An ad has spent enough with no sign-ups")).toBeVisible();
    const stats = await page.locator("main").innerText();
    expect(stats).toMatch(/Spent\s*\$85\s*of \$1,000/i);
    expect(stats).toMatch(/Sign-ups\s*1\b/i);
    expect(stats).toMatch(/Activated\s*1\b/i);
    expect(stats).toMatch(/Per activated\s*\$85/i);

    await page.goto("/admin/marketing");
    await expect(page.getByRole("link", { name: "E2E investors test" }).first()).toBeVisible();
    await expect(page.getByText(STRAY)).toBeVisible();
    await page.goto("/admin");
    await expect(page.getByText("Campaign sign-ups, 30 d")).toBeVisible();

    // Pausing an ad, deleting a spend entry.
    await page.goto(`/admin/marketing/${campaignId}`);
    await page.getByRole("button", { name: "Mark paused" }).nth(1).click();
    await expect(page.getByRole("button", { name: "Resume" })).toBeVisible();
    expect((await sql`select paused from campaign_ads where campaign_id = ${campaignId} and content = 'google-a-search'`)[0].paused).toBe(true);
    await page.getByRole("button", { name: "Delete", exact: true }).first().click();
    await expect.poll(async () => (await sql`select count(*)::int n from campaign_spend where campaign_id = ${campaignId}`)[0].n).toBe(1);

    // Editing and deleting; every change is audited.
    await page.goto(`/admin/marketing/${campaignId}/edit`);
    await page.getByLabel("Notes").fill("Reddit worked; Google didn't.");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await page.waitForURL(/\?saved=1/);
    await expect(page.getByText("Reddit worked; Google didn't.")).toBeVisible();
    const actions = (await sql`select action from admin_audit where admin_email = ${ADMIN_EMAIL} and action like 'marketing.%' and at > now() - interval '5 minutes'`).map((r) => r.action);
    for (const a of ["marketing.create_campaign", "marketing.add_ad", "marketing.add_spend", "marketing.pause_ad", "marketing.delete_spend", "marketing.update_campaign"]) {
      expect(actions, a).toContain(a);
    }
    await page.goto(`/admin/marketing/${campaignId}/edit`);
    await page.getByRole("button", { name: "Delete campaign" }).click();
    await page.waitForURL("**/admin/marketing?deleted=1");
    expect((await sql`select count(*)::int n from campaign_ads where campaign_id = ${campaignId}`)[0].n).toBe(0);
  });

  test("the visit beacon refuses other sites, unknown pages and bots", async ({ sql }) => {
    const campaign = `e2e-${Date.now().toString(36)}-beacon`;
    const beacon = (body: unknown, headers: Record<string, string> = {}) =>
      fetch(`${BASE}/api/visit`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", "x-real-ip": "10.252.0.1", ...headers } });
    expect((await beacon({ audience: "investors", variant: "b" }, { origin: "https://evil.example", "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await beacon({ audience: "nope", variant: "a" })).status).toBe(400);
    expect((await beacon({ audience: "investors", variant: "z" })).status).toBe(400);
    expect((await beacon({ audience: "investors", variant: "a", campaign }, { "user-agent": "Googlebot/2.1" })).status).toBe(204);
    expect(await visits(sql, campaign)).toBe(0);
  });
});
