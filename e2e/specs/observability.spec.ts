import { test, expect, BASE, ADMIN_EMAIL } from "../support/fixtures";

/** Rows from `query`, once there are some (events are written after the response). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- database rows, checked field by field
type Row = Record<string, any>;
async function rows(query: () => Promise<Row[]>, what: string) {
  let found: Row[] = [];
  await expect.poll(async () => (found = await query()).length, { message: what }).toBeGreaterThan(0);
  return found;
}

const telemetry = (body: unknown, headers: Record<string, string> = {}) =>
  fetch(`${BASE}/api/telemetry`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE, "sec-fetch-site": "same-origin", "x-real-ip": `10.250.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`, ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

/** Takes the expected browser errors out of the test's problem list (the page fails on purpose here). */
const expectProblems = (problems: string[], re: RegExp) => {
  const rest = problems.filter((p) => !re.test(p));
  problems.splice(0, problems.length, ...rest);
};

test.describe("observability", () => {
  test("a bad sign-in link is recorded as a security event", async ({ page, sql }) => {
    const token = `not-a-real-token-${Date.now()}`;
    await page.goto(`/auth/verify?token=${token}`);
    await expect(page.getByText("This link has expired")).toBeVisible();
    const events = await rows(() => sql`select * from app_events where name = 'auth.bad_link' and at > now() - interval '1 minute'`, "auth.bad_link");
    expect(JSON.stringify(events)).not.toContain(token);
  });

  test("uncaught browser errors and rejections are reported, with tokens and emails scrubbed", async ({ account, page, sql, problems }) => {
    const acc = await account();
    const stamp = Date.now();
    await page.goto(`/privacy?token=secret-${stamp}`);
    await page.waitForLoadState("networkidle");
    await page.evaluate((s) => {
      setTimeout(() => {
        throw new Error(`e2e-boom-${s} for someone@example.com with le_at_${s}abcdefghijklmnopqrstuvwxyz0123456789`);
      });
      void Promise.reject(new Error(`e2e-rejection-${s}`));
    }, stamp);
    const [boom] = await rows(() => sql`select * from app_events where name = 'client.error' and message like ${`e2e-boom-${stamp}%`}`, "client error");
    expect(boom.message).not.toContain("someone@example.com");
    expect(boom.message).toMatch(/\[email\]/);
    expect(boom.message).not.toContain(`le_at_${stamp}`);
    expect(boom.route).toBe(`${BASE}/privacy`); // the query string (and its token) is dropped
    expect(boom.fingerprint).toBeTruthy(); // browser errors without a digest are grouped too
    expect(boom.user_id).toBe(acc.id);
    await rows(() => sql`select * from app_events where name = 'client.unhandled_rejection' and message = ${`e2e-rejection-${stamp}`}`, "rejection");
    expectProblems(problems, /e2e-(boom|rejection)/);
  });

  test("telemetry endpoint: same-origin only, validated, size-limited, noise dropped, vitals stored", async ({ sql }) => {
    const stamp = Date.now();
    expect((await telemetry({ events: [] }, { origin: "https://evil.example" })).status).toBe(403);
    expect((await telemetry({ events: [] }, { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await telemetry("not json")).status).toBe(400);
    const tooMany = Array(12).fill({ type: "error", kind: "window", message: "x", url: "/" });
    expect((await telemetry({ events: tooMany })).status).toBe(400);
    expect((await telemetry("x".repeat(40_000))).status).toBe(413);

    const noise = await telemetry({ events: [{ type: "error", kind: "window", message: `e2e-noise ${stamp}`, stack: "at foo (chrome-extension://abc/x.js:1:1)", url: "/" }] });
    expect(noise.status).toBe(204);
    const value = 1000 + (stamp % 1000) + 0.5;
    expect((await telemetry({ events: [{ type: "vital", metric: "LCP", value, rating: "good", url: `${BASE}/access/sometoken123` }] })).status).toBe(204);
    const [v] = await rows(() => sql`select * from app_events where name = 'web_vital' and details->>'value' = ${String(value)}`, "web vital");
    expect(v.details.metric).toBe("LCP");
    expect(v.duration_ms).toBe(Math.round(value));
    expect(v.route).toBe(`${BASE}/access/[token]`); // the token in the path is replaced
    expect((await sql`select count(*)::int n from app_events where message like ${`e2e-noise ${stamp}%`}`)[0].n).toBe(0);
  });

  test("telemetry is rate limited per network, and hitting the limit is recorded once, without the address", async ({ sql }) => {
    const ip = `10.251.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
    const before = (await sql`select count(*)::int n from app_events where name = 'auth.rate_limited' and details->>'kind' = 'telemetry:ip'`)[0].n;
    const statuses: number[] = [];
    for (let i = 0; i < 32; i++) {
      statuses.push((await telemetry({ events: [{ type: "vital", metric: "CLS", value: 0.01, rating: "good", url: "/" }] }, { "x-real-ip": ip })).status);
    }
    expect(statuses.filter((s) => s === 429)).toHaveLength(2);
    await expect
      .poll(async () => (await sql`select count(*)::int n from app_events where name = 'auth.rate_limited' and details->>'kind' = 'telemetry:ip'`)[0].n)
      .toBe(before + 1);
    expect(JSON.stringify(await sql`select * from app_events where name = 'auth.rate_limited'`)).not.toContain(ip);
  });

  test("the daily job records its run, prunes old events (keeping errors 90 days) and sends the digest", async ({ cron, fakes, sql, request }) => {
    const tag = `e2e.old_${Date.now()}`;
    await sql`insert into app_events (at, level, source, name, message) values
      (now() - interval '20 days', 'info', 'server', ${`${tag}_info`}, 'old'),
      (now() - interval '20 days', 'error', 'server', ${`${tag}_error`}, 'old')`;
    const mark = await fakes.mark(ADMIN_EMAIL);
    const summary = (await cron()) as { digest: { sentTo: number } };
    expect(summary.digest.sentTo).toBe(1);
    expect((await sql`select count(*)::int n from app_events where name = ${`${tag}_info`}`)[0].n).toBe(0);
    expect((await sql`select count(*)::int n from app_events where name = ${`${tag}_error`}`)[0].n).toBe(1);
    const [run] = await sql`select * from app_events where name = 'cron.run' order by at desc limit 1`;
    expect(run.duration_ms).toBeGreaterThanOrEqual(0);
    const digest = await fakes.waitForEmail(ADMIN_EMAIL, { after: mark, subject: /Daily digest/ });
    expect(digest.text).toMatch(/Daily job: ok/);
    expect((await request.get("/api/cron/check-switches")).status()).toBe(401);
    expect((await request.get("/api/cron/check-switches", { headers: { authorization: "Bearer wrong" } })).status()).toBe(401);
  });

  test("back-office pages: logs with filters, one event, one request, system, overview, a user's events", async ({ admin, account, sql, page, problems }) => {
    const acc = await account();
    const stamp = Date.now();
    await page.evaluate((s) => setTimeout(() => { throw new Error(`e2e-listed-${s}`); }), stamp);
    const [ev] = await rows(() => sql`select * from app_events where message like ${`e2e-listed-${stamp}%`}`, "client error");
    expectProblems(problems, /e2e-listed/);

    const { page: a } = await admin();
    await a.goto("/admin/logs?level=error&hours=24");
    await expect(a.getByText(`e2e-listed-${stamp}`).first()).toBeVisible();
    await a.goto("/admin/logs?name=auth.&hours=24");
    await expect(a.getByText(/auth\./).first()).toBeVisible();
    await a.goto(`/admin/logs/${ev.id}`);
    await expect(a.getByText("this text is untrusted")).toBeVisible();
    await a.goto(`/admin/logs/request/${encodeURIComponent(`req-${stamp}`)}`);
    await expect(a.getByText("Nothing here.")).toBeVisible();
    await a.goto("/admin/system");
    await expect(a.getByText("Scheduled runs, last 14 days")).toBeVisible();
    await a.goto("/admin");
    await expect(a.getByText("Open error groups")).toBeVisible();
    await expect(a.getByText("Daily job").first()).toBeVisible();
    await a.goto(`/admin/users/${acc.id}`);
    await expect(a.getByText("Recent events")).toBeVisible();
    await a.goto(`/admin/errors/${ev.fingerprint}`);
    await expect(a.getByText("Reported by visitors")).toBeVisible();
  });
});

test.describe("observability, site-wide @global", () => {
  test("a server error: digest on the error page, source-mapped stack, one group, one alert an hour, resolve/reopen/mute", async ({ admin, sql, fakes, problems }) => {
    // Other tests' errors may have used this hour's alert; start a fresh hour for it.
    await sql`delete from rate_limits where key like 'alert:errors%'`;
    const { page: a, id: adminId } = await admin();
    const mark = await fakes.mark(ADMIN_EMAIL);
    const fail = async () => {
      await a.goto("/admin/system/test-error");
      await expect(a.getByText("Something went wrong")).toBeVisible();
      return ((await a.getByText(/^Reference: /).textContent()) ?? "").replace("Reference: ", "").trim();
    };

    const reference = await fail();
    expect(reference.length).toBeGreaterThan(3);
    const [err] = await rows(() => sql`select * from app_events where name = 'request.error' and digest = ${reference}`, "server error");
    expect(err).toMatchObject({ level: "error", source: "server", route: "/admin/system/test-error", user_id: adminId });
    expect(err.message).toMatch(/Test error from the back office/);
    expect(err.details.stack).toMatch(/\(src\/app\/admin\/system\/test-error\/page\.tsx:\d+:\d+\)/);
    expect(err.details.routeType).toBe("render");
    const fp = err.fingerprint as string;
    const group = async () => (await sql`select * from error_groups where fingerprint = ${fp}`)[0];

    // The browser reports the error page with the same reference, without opening a second group.
    const [shown] = await rows(() => sql`select * from app_events where name = 'client.error_page' and digest = ${reference}`, "error page report");
    expect(shown).toMatchObject({ source: "client", level: "warn", fingerprint: null });

    const alert = await fakes.waitForEmail(ADMIN_EMAIL, { after: mark, subject: /new errors?:/ });
    expect(alert.text).toContain(`/admin/errors/${fp}`);

    // Again: same group, count 2, no second alert this hour.
    await fail();
    await expect.poll(async () => (await group()).count).toBe(2);
    expect(await fakes.emailsMatching(ADMIN_EMAIL, /new errors?:/, mark)).toHaveLength(1);

    // Resolve; a recurrence reopens it.
    await a.goto("/admin/errors");
    await expect(a.getByText("Test error from the back office").first()).toBeVisible();
    await a.goto(`/admin/errors/${fp}`);
    await expect(a.getByText("Stack trace (latest)")).toBeVisible();
    await a.getByRole("button", { name: "Resolve" }).click();
    await expect(a.getByText("Marked resolved.")).toBeVisible();
    expect((await group()).status).toBe("resolved");
    expect((await sql`select count(*)::int n from admin_audit where action = 'errors.resolve'`)[0].n).toBeGreaterThanOrEqual(1);
    await fail();
    await expect.poll(async () => (await group()).status).toBe("open");
    expect((await group()).status_changed_by).toMatch(/reopened/);

    // Muted stays quiet, however often it happens.
    await a.goto(`/admin/errors/${fp}`);
    await a.getByRole("button", { name: "Mute" }).click();
    await expect(a.getByText("Marked muted.")).toBeVisible();
    await fail();
    await expect.poll(async () => (await group()).count).toBe(4);
    expect((await group()).status).toBe("muted");
    await a.goto("/admin/errors?status=all");
    await expect(a.getByRole("row").filter({ hasText: "Test error from the back office" }).getByRole("cell").nth(3)).toHaveText("4");
    expectProblems(problems, /Test error from the back office|status of 500/);
  });

  test("nothing secret anywhere in the event log after the whole run", async ({ sql }) => {
    const all = JSON.stringify(await sql`select * from app_events`);
    expect(all).not.toMatch(/[a-z0-9.+_-]+@example\.com/i);
    expect(all).not.toContain(ADMIN_EMAIL);
    expect(all).not.toContain(process.env.E2E_CRON_SECRET!);
    expect(all).not.toContain("le_session");
    expect(all).not.toMatch(/token=[A-Za-z0-9_-]{20,}/);
  });
});
