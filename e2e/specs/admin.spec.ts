import { test, expect, uniqueEmail, uniquePhone } from "../support/fixtures";

const audits = (sql: import("postgres").Sql, action: string, userId: string) =>
  sql`select count(*)::int n from admin_audit where action = ${action} and target_user_id = ${userId}`.then((r) => r[0].n as number);

test.describe("back office", () => {
  test("doesn't exist for visitors or ordinary users, even through navigation requests", async ({ page, account, admin, request }) => {
    for (const path of ["/admin", "/admin/users", "/admin/system"]) {
      const res = await request.get(path, { maxRedirects: 0 });
      expect(res.status(), path).toBe(404);
      expect(res.headers()["x-robots-tag"] ?? "", path).toMatch(/noindex/);
    }
    const acc = await account();
    expect((await page.goto("/admin"))?.status()).toBe(404);
    expect((await page.goto(`/admin/users/${acc.id}`))?.status()).toBe(404);
    await page.goto("/dashboard");
    await expect(page.getByRole("link", { name: "Back office" })).toHaveCount(0);

    // A client-side navigation renders the page without its layout; the admin check must not live only in the layout.
    const { page: a } = await admin();
    await a.goto("/admin");
    await expect(a.getByRole("heading", { name: "Overview" })).toBeVisible();
    const nav = a.waitForRequest((r) => r.url().includes("/admin/users") && !!r.headers()["next-router-state-tree"] && !r.headers()["next-router-prefetch"]);
    await a.locator('a[href="/admin/users"]').first().click();
    await a.waitForURL(/\/admin\/users/);
    const navReq = await nav;
    const headers = Object.fromEntries(Object.entries(navReq.headers()).filter(([k]) => ["rsc", "next-router-state-tree", "next-url"].includes(k)));
    const userCookie = (await page.context().cookies()).map((c) => `${c.name}=${c.value}`).join("; ");
    for (const cookie of ["", userCookie]) {
      const body = await (await request.get(navReq.url(), { headers: { ...headers, cookie }, maxRedirects: 0 })).text();
      expect(body).not.toContain(acc.email);
    }
  });

  test("a user's page: contacts, vault (never its contents), switch controls, sign out everywhere", async ({ page, account, admin, sql }) => {
    const acc = await account({ name: "Tess Target" });
    const contactEmail = uniqueEmail("cora");
    await sql`insert into recipients (user_id, name, email) values (${acc.id}, 'Cora Contact', ${contactEmail})`;
    await page.goto("/vault?new=bank");
    await page.getByLabel("Bank", { exact: true }).fill("ING");
    await page.getByLabel("Notes").fill("the secret note 7731");
    await page.getByRole("button", { name: "Add to vault" }).click();
    await expect(page.getByText("✓ Saved")).toBeVisible();

    const { page: a } = await admin();
    // Search finds people by their contacts' addresses too.
    await a.goto("/admin/users");
    await a.getByPlaceholder("Search…").fill(contactEmail);
    await a.getByRole("button", { name: "Search" }).click();
    await a.getByRole("link", { name: acc.email }).click();
    await a.waitForURL(`**/admin/users/${acc.id}`);
    await expect(a.getByText("Cora Contact")).toBeVisible();
    await expect(a.getByText("Bank account").first()).toBeVisible();
    await expect(a.getByText("Contents are encrypted and are deliberately not shown")).toBeVisible();
    expect(await a.content()).not.toContain("secret note 7731");

    // Switch on for free, check in, run the daily check for them, off again. Each is audited.
    await a.getByRole("button", { name: "Turn on (free)" }).click();
    await expect(a.getByText("The release switch is on.")).toBeVisible();
    expect((await sql`select switch_enabled from users where id = ${acc.id}`)[0].switch_enabled).toBe(true);
    expect(await audits(sql, "user.switch_on", acc.id)).toBe(1);
    await a.getByRole("button", { name: "Record a check-in" }).click();
    await expect(a.getByText("Check-in recorded.")).toBeVisible();
    await a.getByRole("button", { name: "Run the daily check now" }).click();
    await expect(a.getByText("Switch check ran for this user.")).toBeVisible();
    await a.getByRole("button", { name: "Turn off", exact: true }).click();
    await expect(a.getByText("The release switch is off.")).toBeVisible();
    expect((await sql`select switch_enabled from users where id = ${acc.id}`)[0].switch_enabled).toBe(false);

    // Signing them out everywhere ends their session at once.
    await a.getByRole("button", { name: "Sign out everywhere" }).click();
    await expect(a.getByText("Signed out everywhere.")).toBeVisible();
    await page.goto("/dashboard");
    await page.waitForURL(/\/login/);
  });

  test("raw data: bad values refused, good ones saved and audited; secrets never shown", async ({ account, admin, sql }) => {
    const acc = await account({ name: "Tess Target" });
    const contactEmail = uniqueEmail("cora");
    const [{ id: contactId }] = await sql`
      insert into recipients (user_id, name, email, claim_token_hash, claim_link_sent_at)
      values (${acc.id}, 'Cora', ${contactEmail}, ${"h" + Date.now() + Math.random()}, now()) returning id`;
    const { page: a } = await admin();

    await a.goto(`/admin/data/users/${acc.id}`);
    await a.getByLabel(/^last_check_in_at/).fill("yesterday-ish");
    await a.getByRole("button", { name: "Save changes" }).click();
    await expect(a.getByText("must be a date and time")).toBeVisible();
    const [{ last_check_in_at }] = await sql`select last_check_in_at from users where id = ${acc.id}`;
    await a.getByLabel(/^last_check_in_at/).fill((last_check_in_at as Date).toISOString());
    await a.getByLabel(/^check_in_interval_days/).fill("45");
    await a.getByLabel(/^name/).fill("Tess Edited");
    await a.getByRole("button", { name: "Save changes" }).click();
    await expect(a.getByText("Saved name, checkInIntervalDays.")).toBeVisible();
    const [edited] = await sql`select name, check_in_interval_days from users where id = ${acc.id}`;
    expect([edited.name, edited.check_in_interval_days]).toEqual(["Tess Edited", 45]);
    const [log] = await sql`select details from admin_audit where action = 'data.update.users' and target_user_id = ${acc.id}`;
    expect(log.details.changes.name.from).toBe("Tess Target");

    // A contact's new address can't use the link sent to the old one.
    await a.goto(`/admin/data/recipients/${contactId}`);
    await a.getByLabel(/^email/).fill(`new-${contactEmail}`);
    await a.getByRole("button", { name: "Save changes" }).click();
    await expect(a.getByText("Saved email.")).toBeVisible();
    const [c] = await sql`select email, claim_token_hash from recipients where id = ${contactId}`;
    expect(c).toEqual({ email: `new-${contactEmail}`, claim_token_hash: null });

    // The browser shows tables but hides what's secret.
    await a.goto("/admin/data");
    await expect(a.getByText("Trusted contacts")).toBeVisible();
    await a.goto(`/admin/data/sessions?col=userId&val=${acc.id}`);
    await expect(a.locator("tbody tr td").first()).toHaveText(/^.{10}…$/);
    expect((await a.goto("/admin/data/nope"))?.status()).toBe(404);
    expect((await a.goto("/admin/data/users/not-a-uuid"))?.status()).toBe(404);
  });

  test("sent emails are logged encrypted, and shown with their secret links redacted", async ({ account, admin, sql }) => {
    const acc = await account();
    const [mail] = await sql`select * from email_log where "to" = ${acc.email} and kind = 'login' order by created_at desc limit 1`;
    expect(mail).toBeTruthy();
    expect(mail.text).not.toContain("Sign in"); // stored encrypted

    const { page: a } = await admin();
    await a.goto(`/admin/emails?q=${encodeURIComponent(acc.email)}`);
    await a.getByRole("link", { name: /sign-in link/ }).first().click();
    await a.waitForURL(/\/admin\/emails\/[0-9a-f-]+$/);
    const plain = await a.locator("pre").first().innerText();
    expect(plain).toMatch(/auth\/verify\?token=\[redacted\]/);
    expect(plain).not.toMatch(/token=[A-Za-z0-9_-]{20,}/);
    await expect(a.frameLocator("iframe").first().getByText("Click the button below to sign in")).toBeVisible();
  });

  test("Paddle webhooks are listed with their outcome", async ({ account, admin, subscribe, sql }) => {
    const acc = await account();
    const { subscriptionId } = await subscribe(acc);
    const [ev] = await sql`select id, outcome from billing_events where user_id = ${acc.id} and event_type = 'subscription.created'`;
    expect(ev.outcome).toBe("applied");

    const { page: a } = await admin();
    await a.goto(`/admin/payments/${ev.id}`);
    await expect(a.getByText("subscription.created").first()).toBeVisible();
    await expect(a.getByText(`"${subscriptionId}"`).first()).toBeVisible();
    await a.goto("/admin/payments");
    await expect(a.getByRole("link", { name: "subscription.created" }).first()).toBeVisible();
  });

  test("deleting an account: its address typed, billing cancelled first (Paddle down → nothing deleted), audit kept", async ({ account, admin, subscribe, fakes, sql }) => {
    const acc = await account();
    const { subscriptionId } = await subscribe(acc);
    const { page: a } = await admin();
    await a.goto(`/admin/users/${acc.id}`);
    const confirm = a.getByLabel(/^Type .* to delete/);
    await confirm.fill("wrong@example.com");
    await a.getByRole("button", { name: "Delete account" }).click();
    await expect(a.getByText("Type the user's email address to confirm.")).toBeVisible();

    await fakes.fail({ service: "paddle", match: subscriptionId, status: 503 });
    await confirm.fill(acc.email);
    await a.getByRole("button", { name: "Delete account" }).click();
    await expect(a.getByText(/Paddle couldn't cancel the subscription/)).toBeVisible();
    expect((await sql`select count(*)::int n from users where id = ${acc.id}`)[0].n).toBe(1);

    await fakes.heal(subscriptionId);
    await confirm.fill(acc.email);
    await a.getByRole("button", { name: "Delete account" }).click();
    await a.waitForURL("**/admin/users?deleted=1");
    expect((await sql`select count(*)::int n from users where id = ${acc.id}`)[0].n).toBe(0);
    expect((await fakes.subscription(subscriptionId)).status).toBe("canceled");

    await a.goto(`/admin/audit?q=${encodeURIComponent(acc.email)}`);
    await expect(a.getByText("user.delete").first()).toBeVisible();
  });

  test("suspending an account: signed out, can't sign in, no codes, switch paused; lifting it restarts the schedule", async ({ page, account, admin, signIn, fakes, sql, cron, newPage }) => {
    const acc = await account();
    const phone = uniquePhone();
    await sql`insert into user_identities (user_id, kind, value) values (${acc.id}, 'phone', ${phone})`;
    const { page: a } = await admin();

    await a.goto(`/admin/users/${acc.id}`);
    await a.getByLabel("Reason (kept in the audit log)").fill("e2e: emailing strangers");
    await a.getByRole("button", { name: "Suspend account" }).click();
    await expect(a.getByText("Account suspended: signed out everywhere")).toBeVisible();
    const [s] = await sql`select suspended_at, suspended_reason from users where id = ${acc.id}`;
    expect(s.suspended_at).toBeTruthy();
    expect(s.suspended_reason).toBe("e2e: emailing strangers");
    expect((await sql`select count(*)::int n from sessions where user_id = ${acc.id}`)[0].n).toBe(0);
    expect(await audits(sql, "user.suspend", acc.id)).toBe(1);
    await page.goto("/dashboard");
    await page.waitForURL(/\/login/);

    // A sign-in link doesn't open it.
    await signIn(page, acc.email, { expectUrl: /suspended=1/ });
    await expect(page.getByText("This account is suspended")).toBeVisible();
    expect((await sql`select count(*)::int n from sessions where user_id = ${acc.id}`)[0].n).toBe(0);

    // Its phone number is treated as unknown: the page says the usual thing, but no code goes out.
    const p = await newPage();
    await p.goto("/login");
    await p.getByRole("tab", { name: "Phone (WhatsApp)" }).click();
    await p.getByLabel("Phone number").fill(phone);
    await p.getByRole("button", { name: "Send me a code on WhatsApp" }).click();
    await expect(p.getByText("we sent it a 6-digit code on WhatsApp")).toBeVisible();
    expect(await fakes.messages(phone)).toHaveLength(0);

    // Its switch is paused: an overdue check-in sends nothing.
    await sql`update users set switch_enabled = true, switch_status = 'active', billing_status = 'active',
              last_check_in_at = now() - interval '60 days' where id = ${acc.id}`;
    const mark = await fakes.mark(acc.email);
    await cron();
    const [u] = await sql`select switch_status, last_reminder_at from users where id = ${acc.id}`;
    expect(u).toEqual({ switch_status: "active", last_reminder_at: null });
    expect(await fakes.mark(acc.email)).toBe(mark);

    await a.goto("/admin/users?filter=suspended");
    await expect(a.getByRole("link", { name: acc.email }).first()).toBeVisible();

    await a.goto(`/admin/users/${acc.id}`);
    await a.getByRole("button", { name: "Lift the suspension" }).click();
    await expect(a.getByText("Suspension lifted")).toBeVisible();
    const [after] = await sql`select suspended_at, last_check_in_at > now() - interval '1 minute' as fresh from users where id = ${acc.id}`;
    expect(after).toEqual({ suspended_at: null, fresh: true });
    await signIn(page, acc.email, { expectUrl: /\/dashboard/ });
  });

  test("system page runs the daily job; the overview and audit log open", async ({ admin }) => {
    const { page: a } = await admin();
    await a.goto("/admin/system");
    await a.getByRole("button", { name: "Run it now" }).click();
    await expect(a.getByText("Daily check finished")).toBeVisible();
    await a.goto("/admin");
    await expect(a.getByText("Needs attention")).toBeVisible();
    await a.goto("/admin/audit");
    await expect(a.getByRole("heading", { level: 1 })).toBeVisible();
  });
});
