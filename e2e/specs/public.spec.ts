import { test, expect, BASE } from "../support/fixtures";

test.describe("public pages @mobile", () => {
  test("homepage pitches the product and links to sign-up", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("link", { name: "Start your vault" }).first()).toBeVisible();
    await expect(page.getByText("Free to write. One plan to switch it on.")).toBeVisible();
    await page.getByRole("link", { name: "Start your vault" }).first().click();
    await expect(page).toHaveURL(/\/login/);
    await expect(page.getByLabel("Email address")).toBeVisible();
  });

  test("every ad design renders; unknown ones are 404", async ({ page, request }) => {
    for (const slug of ["family", "investors", "crypto"]) {
      for (const path of [`/for/${slug}`, `/for/${slug}/a`, `/for/${slug}/b`, `/for/${slug}/c`]) {
        expect((await request.get(path)).status(), path).toBe(200);
      }
    }
    expect((await request.get("/for/does-not-exist")).status()).toBe(404);
    expect((await request.get("/for/crypto/zz")).status()).toBe(404);
    await page.goto("/for");
    await expect(page.locator("iframe").first()).toBeVisible();
  });

  test("an ad carries its campaign to the homepage and on to sign-up", async ({ page }) => {
    await page.goto("/for/crypto?utm_source=e2e&utm_campaign=launch");
    await page.locator("main a[href^='/?']").first().click();
    await page.waitForURL(/\/\?from=crypto&utm_source=e2e&utm_campaign=launch$/);
    await page.getByRole("link", { name: "Start your vault" }).first().click();
    await page.waitForURL(/\/login\?from=crypto.*utm_campaign=launch/);
  });

  test("legal pages name the operator and Paddle", async ({ page }) => {
    for (const path of ["/terms", "/privacy"]) {
      await page.goto(path);
      await expect(page.getByText("Loose Ends Test Ltd").first(), path).toBeVisible();
    }
    await page.goto("/refunds");
    await expect(page.getByRole("heading", { name: "14-day money-back guarantee" })).toBeVisible();
    await page.goto("/terms");
    await expect(page.getByText(/Paddle\.com is the Merchant of Record/).first()).toBeVisible();
  });

  test("a page that doesn't exist shows the not-found page", async ({ page }) => {
    const res = await page.goto("/no-such-page");
    expect(res?.status()).toBe(404);
    await expect(page.getByRole("heading").first()).toBeVisible();
  });
});

test.describe("search engines and headers", () => {
  test("only the homepage and ad pages are indexable", async ({ request }) => {
    expect(await (await request.get("/robots.txt")).text()).toMatch(/Disallow: \//);
    expect(await (await request.get("/sitemap.xml")).text()).toMatch(/\/for\/crypto/);
    expect((await request.get("/for/crypto")).headers()["x-robots-tag"]).toBeUndefined();
    expect(await (await request.get("/for/crypto")).text()).not.toMatch(/<meta name="robots" content="noindex/);
    expect(await (await request.get("/for/crypto/b")).text()).toMatch(/<meta name="robots" content="noindex/);
    for (const path of ["/login", "/dashboard", "/admin", "/check-in", "/subscribe"]) {
      expect((await request.get(path, { maxRedirects: 0 })).headers()["x-robots-tag"] ?? "", path).toMatch(/noindex/);
    }
  });

  test("security headers: same-origin policy, Paddle only on /subscribe, no framing", async ({ request }) => {
    const login = (await request.get("/login")).headers();
    expect(login["content-security-policy"]).toMatch(/default-src 'self'/);
    expect(login["content-security-policy"]).toMatch(/frame-ancestors 'none'/);
    expect(login["content-security-policy"]).not.toMatch(/paddle/);
    expect(login["referrer-policy"]).toBe("no-referrer");
    expect(login["x-content-type-options"]).toBe("nosniff");
    expect(login["x-frame-options"]).toBe("DENY");
    const subscribe = (await request.get("/subscribe", { maxRedirects: 0 })).headers();
    expect(subscribe["content-security-policy"]).toMatch(/frame-src https:\/\/buy\.paddle\.com/);
    const ad = (await request.get("/for/crypto/a")).headers();
    expect(ad["content-security-policy"]).toMatch(/frame-ancestors 'self'/);
  });

  test("private pages send visitors to sign in", async ({ page }) => {
    for (const path of ["/dashboard", "/vault", "/contacts", "/settings", "/onboarding", "/subscribe"]) {
      await page.goto(path);
      await expect(page, path).toHaveURL(/\/login/);
    }
  });

  test("machine endpoints refuse strangers", async ({ request }) => {
    expect((await request.get("/api/cron/check-switches")).status()).toBe(401);
    expect((await request.get("/api/cron/check-switches", { headers: { authorization: "Bearer nope" } })).status()).toBe(401);
    expect((await request.post("/api/paddle/webhook", { data: { event_type: "subscription.created" } })).status()).toBe(401);
    const health = await (await request.get("/api/health")).json();
    expect(health.ok).toBe(true);
    expect(JSON.stringify(health)).not.toMatch(/fake|re_|pdl_/); // booleans and names only, never values
    expect(BASE).toBeTruthy();
  });
});
