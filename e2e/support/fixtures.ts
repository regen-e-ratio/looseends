/**
 * Shared fixtures for every spec: a database connection, the fake services, and helpers for the things most tests
 * need (an account, a sign-in, a run of the daily job). Every test gets its own network address (x-real-ip), so
 * per-network limits don't spill between tests running in parallel, and every page fails its test on an uncaught
 * error, a Content-Security-Policy violation, or a request to the real internet.
 */
import { test as base, expect, type BrowserContext, type Page } from "@playwright/test";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import postgres from "postgres";
import { FakesClient } from "./fakes-client";

export const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3100";
export const FAKES = process.env.E2E_FAKES_URL ?? "http://127.0.0.1:3101";
export const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? "admin@looseends.test";
const CRON_SECRET = process.env.E2E_CRON_SECRET ?? "";
const FAKE_PADDLE_JS = readFileSync(path.join(__dirname, "..", "fakes", "paddle.js"), "utf8");

let counter = 0;
/** A unique address for this run, so tests never share accounts or per-address limits. */
export function uniqueEmail(label = "user"): string {
  return `${label}.${Date.now().toString(36)}${(counter++).toString(36)}${Math.random().toString(36).slice(2, 6)}@example.com`;
}
/** A unique phone number in E.164 (Portuguese mobile range). */
export function uniquePhone(): string {
  return `+3519${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`;
}
function uniqueIp(): string {
  const n = Math.floor(Math.random() * 2 ** 24);
  return `10.${(n >> 16) & 255}.${(n >> 8) & 255}.${n & 255}`;
}

type Problems = string[];

export type Account = { id: string; email: string; page: Page };

type Fixtures = {
  ip: string;
  problems: Problems;
  fakes: FakesClient;
  /** Signs in through the real sign-in flow (email link from the fake inbox). */
  signIn: (page: Page, email: string, opts?: { expectUrl?: RegExp }) => Promise<void>;
  /** A new account, signed in on `page` (or a new page), past the guided setup unless asked otherwise. */
  account: (opts?: { email?: string; name?: string; onboarded?: boolean; subscribed?: boolean; page?: Page }) => Promise<Account>;
  /** A new browser page with its own cookies (another person, or a signed-out visitor). */
  newPage: () => Promise<Page>;
  /** Runs the daily job, waiting for another test's run to finish first. Returns its summary. */
  cron: () => Promise<Record<string, unknown>>;
  /** Pays for a subscription at the fake Paddle (webhooks included), as if through the checkout. */
  subscribe: (acc: { id: string; email: string }) => Promise<{ subscriptionId: string }>;
  /**
   * A signed-in back-office page (ADMIN_EMAIL). The session is written straight to the database: the admin's address
   * would otherwise hit the sign-in-link limits (5 per 15 minutes) when many tests run. Signing in itself is tested elsewhere.
   */
  admin: () => Promise<{ page: Page; id: string }>;
};

type WorkerFixtures = { sql: postgres.Sql };

/** Sends the browser's requests to the real internet nowhere, and serves the fake Paddle.js instead of Paddle's. */
async function isolate(context: BrowserContext, ip: string, problems: Problems) {
  await context.setExtraHTTPHeaders({ "x-real-ip": ip });
  await context.route(/^https?:\/\/(?!localhost[:/]|127\.0\.0\.1[:/])/, async (route) => {
    const url = new URL(route.request().url());
    if (url.href === "https://cdn.paddle.com/paddle/v2/paddle.js") {
      return route.fulfill({ status: 200, contentType: "application/javascript", body: FAKE_PADDLE_JS });
    }
    if (url.hostname === "sandbox-api.paddle.com" && url.pathname === "/__fake/checkout") {
      const res = await fetch(`${FAKES}/paddle/__checkout`, { method: "POST", headers: { "content-type": "application/json" }, body: route.request().postData() ?? "{}" });
      return route.fulfill({ status: res.status, contentType: "application/json", body: await res.text(), headers: { "access-control-allow-origin": "*" } });
    }
    problems.push(`request to the real internet blocked: ${url.href}`);
    return route.abort("blockedbyclient");
  });
}

function watch(page: Page, problems: Problems) {
  page.on("pageerror", (e) => problems.push(`uncaught error on ${page.url()}: ${e.message}`));
  page.on("console", (m) => {
    const text = m.text();
    if (/Content Security Policy/i.test(text)) problems.push(`CSP violation on ${page.url()}: ${text}`);
  });
  page.on("dialog", (d) => void d.accept());
}

export const test = base.extend<Fixtures, WorkerFixtures>({
  sql: [
    async ({}, use) => {
      const sql = postgres(process.env.E2E_DATABASE_URL!, { max: 2, onnotice: () => {} });
      await use(sql);
      await sql.end();
    },
    { scope: "worker" },
  ],
  ip: async ({}, use) => use(uniqueIp()),
  problems: async ({}, use, testInfo) => {
    const problems: Problems = [];
    await use(problems);
    // Checked after the test, so a test that fails on its own reports its own error first.
    if (testInfo.status === "passed") expect(problems, "no page errors, CSP violations or outside requests").toEqual([]);
  },
  context: async ({ context, ip, problems }, use) => {
    await isolate(context, ip, problems);
    await use(context);
  },
  page: async ({ page, problems }, use) => {
    watch(page, problems);
    await use(page);
  },
  newPage: async ({ browser, ip, problems }, use, testInfo) => {
    const contexts: BrowserContext[] = [];
    await use(async () => {
      const { viewport, userAgent, deviceScaleFactor, isMobile, hasTouch, locale, timezoneId } = testInfo.project.use;
      const ctx = await browser.newContext({ viewport, userAgent, deviceScaleFactor, isMobile, hasTouch, locale, timezoneId, baseURL: BASE });
      contexts.push(ctx);
      await isolate(ctx, ip, problems);
      const p = await ctx.newPage();
      watch(p, problems);
      return p;
    });
    for (const c of contexts) await c.close();
  },
  fakes: async ({}, use) => use(new FakesClient(FAKES, BASE)),
  signIn: async ({ fakes }, use) => {
    await use(async (page, email, opts = {}) => {
      const mark = await fakes.mark(email);
      if (!new URL(page.url() === "about:blank" ? BASE : page.url()).pathname.startsWith("/login")) await page.goto("/login");
      await page.getByLabel("Email address").fill(email);
      await page.getByRole("button", { name: "Email me a sign-in link" }).click();
      await expect(page.getByText("Check your email")).toBeVisible();
      const mail = await fakes.waitForEmail(email, { after: mark, subject: /sign-in link/ });
      await page.goto(fakes.link(mail, "/auth/verify"));
      await page.getByRole("button", { name: "Continue" }).click();
      await page.waitForURL(opts.expectUrl ?? /\/(onboarding|dashboard)/);
    });
  },
  account: async ({ page, sql, signIn, subscribe }, use) => {
    let usedDefaultPage = false;
    await use(async (opts = {}) => {
      const target = opts.page ?? (usedDefaultPage ? undefined : page);
      if (!target) throw new Error("account(): pass `page` for a second account (use newPage())");
      if (target === page) usedDefaultPage = true;
      const email = opts.email ?? uniqueEmail("owner");
      await signIn(target, email, { expectUrl: /\/onboarding/ });
      const [{ id }] = await sql<{ id: string }[]>`select id from users where email = ${email}`;
      if (opts.onboarded !== false) {
        await sql`update users set onboarded_at = now(), name = ${opts.name ?? "Test Owner"} where id = ${id}`;
      }
      if (opts.subscribed) await subscribe({ id, email });
      return { id, email, page: target };
    });
  },
  cron: async ({ request }, use) => {
    await use(async () => {
      for (let i = 0; i < 120; i++) {
        const res = await request.get(`${BASE}/api/cron/check-switches`, { headers: { authorization: `Bearer ${CRON_SECRET}` } });
        expect(res.status(), "the daily job answers 200").toBe(200);
        const body = await res.json();
        if (!body.skipped) return body;
        await new Promise((r) => setTimeout(r, 500)); // another test's run holds the lease
      }
      throw new Error("the daily job stayed busy for a minute");
    });
  },
  subscribe: async ({ fakes, sql }, use) => {
    await use(async (acc) => {
      const { subscription } = await fakes.createSubscription({ email: acc.email, userId: acc.id });
      await expect
        .poll(async () => (await sql`select billing_status from users where id = ${acc.id}`)[0]?.billing_status, { message: "the webhook made them a member" })
        .toBe("active");
      return { subscriptionId: subscription.id };
    });
  },
  admin: async ({ newPage, sql }, use) => {
    await use(async () => {
      const [{ id }] = await sql<{ id: string }[]>`
        insert into users (email, name, onboarded_at) values (${ADMIN_EMAIL}, 'Test Admin', now())
        on conflict (email) do update set email = excluded.email returning id`;
      await sql`insert into user_identities (user_id, kind, value) values (${id}, 'email', ${ADMIN_EMAIL}) on conflict do nothing`;
      const token = randomBytes(32).toString("base64url");
      await sql`insert into sessions (token_hash, user_id, expires_at)
        values (${createHash("sha256").update(token).digest("hex")}, ${id}, now() + interval '1 day')`;
      const page = await newPage();
      await page.context().addCookies([{ name: "le_session", value: token, url: BASE, httpOnly: true, sameSite: "Lax" }]);
      return { page, id };
    });
  },
});

export { expect };

/** Runs a query until it returns the expected value (for effects that happen after a response, like webhooks). */
export async function eventually<T>(fn: () => Promise<T>, expected: T, message?: string) {
  await expect.poll(fn, { message, timeout: 15_000 }).toEqual(expected);
}
