import { test, expect, uniqueEmail, type Account } from "../support/fixtures";
import type { Page } from "@playwright/test";

/** Whether the page is wider than the screen (it can be scrolled sideways), and what sticks out. */
async function overflow(page: Page) {
  return page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    if (document.documentElement.scrollWidth <= width + 1) return null;
    const culprits = [...document.querySelectorAll("body *")]
      .filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.right > width + 1 && getComputedStyle(el).position !== "fixed";
      })
      .slice(0, 5)
      .map((el) => `${el.tagName.toLowerCase()}.${String(el.className).split(" ").slice(0, 3).join(".")} → ${Math.round(el.getBoundingClientRect().right)}px`);
    return { width, scrollWidth: document.documentElement.scrollWidth, culprits };
  });
}

async function expectNoSideways(page: Page, path: string) {
  await page.goto(path);
  await page.waitForLoadState("networkidle");
  expect.soft(await overflow(page), `${path} fits the screen`).toBeNull();
}

/** An account with something in every part of the app, so the pages show real content. */
async function filledAccount(account: (o?: object) => Promise<Account>, page: Page) {
  const acc = await account({ name: "Maria Constança de Albuquerque e Vasconcelos" });
  await page.goto("/contacts/new");
  await page.getByLabel("Name", { exact: true }).fill("Bartholomew Featherstonehaugh-Cholmondeley");
  await page.getByLabel("Email", { exact: true }).fill(uniqueEmail("a-very-long-address-for-testing-wrapping"));
  await page.getByRole("button", { name: "Add contact" }).click();
  await page.waitForURL("**/contacts?saved=1");
  await page.goto("/vault?new=bank");
  await page.getByLabel("Bank", { exact: true }).fill("Caixa Geral de Depósitos — conta à ordem principal da família");
  await page.getByLabel("Notes").fill("https://www.example.com/a/really/long/url/without/any/spaces/that/could/overflow/the/layout/if/not/wrapped");
  await page.getByRole("button", { name: "Add to vault" }).click();
  await expect(page.getByText("✓ Saved")).toBeVisible();
  return acc;
}

test.describe("nothing scrolls sideways on a phone @mobile", () => {
  test("public pages", async ({ page, isMobile }) => {
    test.skip(!isMobile, "phones only");
    for (const path of ["/", "/login", "/terms", "/privacy", "/refunds", "/for/crypto", "/for/family/b", "/for/investors/c", "/no-such-page"]) {
      await expectNoSideways(page, path);
    }
  });

  test("signed-in pages, with long names and text", async ({ page, account, sql, isMobile }) => {
    test.skip(!isMobile, "phones only");
    const acc = await filledAccount(account, page);
    const [contact] = await sql`select id from recipients where user_id = ${acc.id}`;
    const [item] = await sql`select id from items where user_id = ${acc.id}`;
    for (const path of [
      "/dashboard",
      "/vault",
      `/vault?item=${item.id}`,
      ...["subscription", "bank", "investment", "crypto", "insurance", "digital", "other", "message"].map((k) => `/vault?new=${k}`),
      "/contacts",
      "/contacts/new",
      `/contacts/${contact.id}`,
      `/preview/${contact.id}`,
      "/settings",
      "/subscribe",
    ]) {
      await expectNoSideways(page, path);
    }
  });

  test("the guided setup", async ({ page, account, isMobile }) => {
    test.skip(!isMobile, "phones only");
    await account({ onboarded: false });
    await expectNoSideways(page, "/onboarding");
  });
});

test.describe("ad pages fit one screen", () => {
  const SIZES = [
    [375, 667], [390, 844], [412, 915], [768, 1024], [1280, 720], [1366, 768], [1440, 900], [1920, 1080],
  ] as const;

  test("every design at 8 screen sizes: no scrolling, button visible", async ({ page, isMobile }) => {
    test.skip(isMobile, "sizes are set by the test");
    await page.goto("/for");
    const urls = await page.$$eval('a[href^="/for/"]', (as) => [...new Set(as.map((a) => a.getAttribute("href")!).filter((h) => /^\/for\/[^/]+\/[^/]+$/.test(h)))]);
    expect(urls.length).toBeGreaterThan(0);
    const problems: string[] = [];
    for (const [width, height] of SIZES) {
      await page.setViewportSize({ width, height });
      for (const url of urls) {
        await page.goto(url, { waitUntil: "networkidle" });
        const r = await page.evaluate(() => {
          const cta = [...document.querySelectorAll("main a")].find((a) => a.getAttribute("href")?.startsWith("/"));
          const box = cta?.getBoundingClientRect();
          const root = document.documentElement;
          return { h: root.scrollHeight, w: root.scrollWidth, bottom: box?.bottom ?? Infinity, right: box?.right ?? Infinity };
        });
        if (r.h > height + 1) problems.push(`${url} ${width}×${height}: scrolls (${r.h}px tall)`);
        if (r.w > width + 1) problems.push(`${url} ${width}×${height}: scrolls sideways (${r.w}px wide)`);
        if (r.bottom > height || r.right > width) problems.push(`${url} ${width}×${height}: button off-screen`);
      }
    }
    expect(problems).toEqual([]);
  });
});
