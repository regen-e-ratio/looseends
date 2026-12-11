import { test, expect, uniqueEmail, type Account } from "../support/fixtures";
import type postgres from "postgres";

async function withContact(sql: postgres.Sql, acc: Account) {
  await sql`insert into recipients (user_id, name, email) values (${acc.id}, 'Anna Example', ${uniqueEmail("anna")})`;
}
const billing = async (sql: postgres.Sql, id: string) =>
  (await sql`select billing_status, billing_subscription_id, billing_customer_id, billing_cancels_at, switch_enabled from users where id = ${id}`)[0];

test.describe("paying through the checkout @mobile", () => {
  test("pay in the checkout overlay: the subscription is confirmed and the switch turns on", async ({ page, account, fakes, sql }) => {
    const acc = await account();
    await withContact(sql, acc);
    await page.goto("/subscribe");
    await expect(page.getByRole("heading", { name: "Activate your release switch" })).toBeVisible();
    await expect(page.getByTestId("plan-price")).toHaveText("€39.00"); // the price Paddle quotes in the visitor's currency
    await page.getByRole("button", { name: /^Subscribe: billed yearly/ }).click();
    const checkout = page.getByRole("dialog", { name: "Paddle checkout" });
    await expect(checkout.getByTestId("fake-paddle-email")).toHaveText(`Paying as ${acc.email}`);
    await checkout.getByRole("button", { name: "Pay now" }).click();
    await expect(page.getByText("Thank you! Your payment went through.")).toBeVisible();
    await page.waitForURL(/\/dashboard/);
    await expect(page.getByText("Your switch is active")).toBeVisible();

    const b = await billing(sql, acc.id);
    expect(b).toMatchObject({ billing_status: "active", switch_enabled: true });
    const sub = await fakes.subscription(b.billing_subscription_id);
    expect(sub.custom_data).toEqual({ userId: acc.id }); // the checkout tied the payment to this account
    await page.goto("/settings");
    await expect(page.getByText(/^Renews on /)).toBeVisible();
    // Paying again isn't offered.
    await page.goto("/subscribe");
    await expect(page).toHaveURL(/\/dashboard/);
  });

  test("a declined card can be retried with another one", async ({ page, account, sql }) => {
    const acc = await account();
    await withContact(sql, acc);
    await page.goto("/subscribe");
    await page.getByRole("button", { name: /^Subscribe: billed yearly/ }).click();
    const checkout = page.getByRole("dialog", { name: "Paddle checkout" });
    await checkout.getByLabel("Card number").fill("4000 0000 0000 0002");
    await checkout.getByRole("button", { name: "Pay now" }).click();
    await expect(checkout.getByRole("alert")).toHaveText("Your card was declined.");
    expect((await billing(sql, acc.id)).billing_status).toBe("none");
    await checkout.getByLabel("Card number").fill("4242 4242 4242 4242");
    await checkout.getByRole("button", { name: "Pay now" }).click();
    await page.waitForURL(/\/dashboard/);
    expect((await billing(sql, acc.id)).billing_status).toBe("active");
  });

  test("closing the checkout changes nothing", async ({ page, account, sql }) => {
    const acc = await account();
    await page.goto("/subscribe");
    await page.getByRole("button", { name: /^Subscribe: billed yearly/ }).click();
    await page.getByRole("button", { name: "Close checkout" }).click();
    await expect(page.getByRole("dialog", { name: "Paddle checkout" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Subscribe: billed yearly/ })).toBeEnabled();
    expect((await billing(sql, acc.id)).billing_status).toBe("none");
  });

  test("without Paddle's webhooks, the page still confirms the payment by asking Paddle", async ({ page, account, sql }) => {
    const acc = await account();
    await withContact(sql, acc);
    await page.addInitScript(() => ((window as unknown as { __fakePaddle: object }).__fakePaddle = { webhooks: false }));
    await page.goto("/subscribe");
    await page.getByRole("button", { name: /^Subscribe: billed yearly/ }).click();
    await page.getByRole("button", { name: "Pay now" }).click();
    await page.waitForURL(/\/dashboard/);
    expect((await billing(sql, acc.id)).billing_status).toBe("active");
  });

  test("if Paddle's API is briefly down, the page keeps trying and gets there", async ({ page, account, sql, fakes }) => {
    const acc = await account();
    await withContact(sql, acc);
    await page.addInitScript(() => ((window as unknown as { __fakePaddle: object }).__fakePaddle = { webhooks: false }));
    await fakes.fail({ service: "paddle", match: acc.id, status: 503, times: 3 });
    await page.goto("/subscribe");
    await page.getByRole("button", { name: /^Subscribe: billed yearly/ }).click();
    await page.getByRole("button", { name: "Pay now" }).click();
    await expect(page.getByText("Setting up your vault…")).toBeVisible();
    await page.waitForURL(/\/dashboard/, { timeout: 30_000 });
    expect((await billing(sql, acc.id)).billing_status).toBe("active");
  });

  test("another account's payment can't be claimed", async ({ page, account, newPage, sql, fakes }) => {
    const victim = await account();
    expect(page).toBeTruthy();
    const { transaction } = await fakes.createSubscription({ email: victim.email, userId: victim.id, webhooks: false });
    const p = await newPage();
    const attacker = await account({ page: p });
    await p.goto("/subscribe");
    await expect(p.getByRole("button", { name: /^Subscribe: billed yearly/ })).toBeEnabled();
    // The victim's transaction id, replayed into this page as if Paddle had completed a checkout with it.
    await p.evaluate((txn) => {
      const paddle = (window as unknown as { PaddleBillingV1: { __emit: (name: string, data: object) => void } }).PaddleBillingV1;
      paddle.__emit("checkout.completed", { transaction_id: txn });
    }, transaction.id);
    await expect(p.getByText("This payment belongs to another account.")).toBeVisible();
    expect((await billing(sql, attacker.id)).billing_status).toBe("none");
    expect((await billing(sql, victim.id)).billing_status).toBe("none"); // nothing applied to anyone
  });
});

test.describe("subscription lifecycle (changes made at Paddle)", () => {
  async function member(account: (o?: object) => Promise<Account>, sql: postgres.Sql, subscribe: (a: Account) => Promise<{ subscriptionId: string }>) {
    const acc = await account();
    await withContact(sql, acc);
    const { subscriptionId } = await subscribe(acc);
    await expect.poll(async () => (await billing(sql, acc.id)).switch_enabled).toBe(true);
    return { acc, subscriptionId };
  }

  test("a failed renewal payment shows a warning; the switch keeps running", async ({ page, account, sql, subscribe, fakes }) => {
    const { acc, subscriptionId } = await member(account, sql, subscribe);
    await fakes.changeSubscription(subscriptionId, { status: "past_due" });
    await expect.poll(async () => (await billing(sql, acc.id)).billing_status).toBe("past_due");
    await page.goto("/settings");
    await expect(page.getByText("We couldn't take your last payment and will try again.")).toBeVisible();
    expect((await billing(sql, acc.id)).switch_enabled).toBe(true);
  });

  test("cancelled for the end of the period: the date is shown", async ({ page, account, sql, subscribe, fakes }) => {
    const { acc, subscriptionId } = await member(account, sql, subscribe);
    await fakes.changeSubscription(subscriptionId, { cancelAtPeriodEnd: true });
    await expect.poll(async () => (await billing(sql, acc.id)).billing_cancels_at).not.toBeNull();
    await page.goto("/settings");
    await expect(page.getByText(/^Your subscription ends on /)).toBeVisible();
  });

  test("an ended subscription keeps the switch running, but once off it needs a renewal", async ({ page, account, sql, subscribe, fakes }) => {
    const { acc, subscriptionId } = await member(account, sql, subscribe);
    await fakes.changeSubscription(subscriptionId, { status: "canceled" });
    await expect.poll(async () => (await billing(sql, acc.id)).billing_status).toBe("canceled");
    expect((await billing(sql, acc.id)).switch_enabled).toBe(true);
    await page.goto("/vault");
    await expect(page.getByText("Your subscription has ended. Your release switch keeps running")).toBeVisible();
    await expect(page.getByRole("button", { name: "+ Add" })).toBeVisible(); // writing stays free

    await page.goto("/settings");
    await page.getByLabel(/Switch is on/).uncheck();
    await page.getByRole("button", { name: "Save switch settings" }).click();
    await expect(page.getByText("Saved. Your timer starts from today.")).toBeVisible();
    await page.reload();
    await page.getByLabel(/Switch is off/).check();
    await page.getByRole("button", { name: "Save and subscribe to turn it on" }).click();
    await page.waitForURL("**/subscribe");
    await expect(page.getByRole("heading", { name: "Renew your subscription" })).toBeVisible();
    expect((await billing(sql, acc.id)).switch_enabled).toBe(false);

    // Renewing through the checkout turns it back on.
    await page.getByRole("button", { name: /^Renew: billed yearly/ }).click();
    await page.getByRole("button", { name: "Pay now" }).click();
    await page.waitForURL(/\/dashboard/);
    await expect.poll(async () => (await billing(sql, acc.id)).switch_enabled).toBe(true);
    expect((await billing(sql, acc.id)).billing_status).toBe("active");
  });

  test("late and repeated webhooks are harmless", async ({ account, sql, subscribe, fakes }) => {
    const { acc, subscriptionId } = await member(account, sql, subscribe);
    const sub = await fakes.subscription(subscriptionId);
    await fakes.changeSubscription(subscriptionId, { status: "canceled" });
    await expect.poll(async () => (await billing(sql, acc.id)).billing_status).toBe("canceled");
    // The older "active" state arrives late: ignored.
    expect((await fakes.webhook("subscription.updated", sub)).status).toBe(200);
    expect((await billing(sql, acc.id)).billing_status).toBe("canceled");
    // The same event twice: still fine.
    const latest = await fakes.subscription(subscriptionId);
    expect((await fakes.webhook("subscription.canceled", latest)).status).toBe(200);
    expect((await fakes.webhook("subscription.canceled", latest)).status).toBe(200);
    expect((await billing(sql, acc.id)).billing_status).toBe("canceled");
  });

  test("webhooks with a wrong or old signature are refused", async ({ request, account, sql }) => {
    const acc = await account();
    const body = JSON.stringify({ event_type: "subscription.created", data: { id: "sub_x", status: "active", customer_id: "ctm_x", updated_at: new Date().toISOString(), custom_data: { userId: acc.id } } });
    const ts = Math.floor(Date.now() / 1000);
    for (const signature of [`ts=${ts};h1=${"0".repeat(64)}`, `ts=${ts - 3600};h1=deadbeef`, "garbage"]) {
      const res = await request.post("/api/paddle/webhook", { data: body, headers: { "content-type": "application/json", "paddle-signature": signature } });
      expect(res.status(), signature).toBe(401);
    }
    expect((await billing(sql, acc.id)).billing_status).toBe("none");
  });

  test("Manage subscription opens Paddle's customer portal; if Paddle is down, people are told", async ({ page, account, sql, subscribe, fakes }) => {
    const { acc } = await member(account, sql, subscribe);
    await page.route("https://customer-portal.paddle.com/**", (r) => r.fulfill({ status: 200, contentType: "text/html", body: "<h1>Fake Paddle portal</h1>" }));
    await page.goto("/settings");
    await page.getByRole("button", { name: "Manage subscription" }).click();
    await expect(page.getByRole("heading", { name: "Fake Paddle portal" })).toBeVisible();
    expect(page.url()).toContain(`customer=${(await billing(sql, acc.id)).billing_customer_id}`);

    await fakes.fail({ service: "paddle", match: (await billing(sql, acc.id)).billing_customer_id, status: 503 });
    await page.goto("/settings");
    await page.getByRole("button", { name: "Manage subscription" }).click();
    await page.waitForURL(/billing=unavailable/);
    await fakes.heal((await billing(sql, acc.id)).billing_customer_id);
  });

  test("a renewal reminder goes out 30 days before, once", async ({ account, sql, subscribe, fakes, cron }) => {
    const { acc } = await member(account, sql, subscribe);
    await sql`update users set billing_period_ends_at = now() + interval '20 days' where id = ${acc.id}`;
    await cron();
    const mail = await fakes.waitForEmail(acc.email, { subject: /subscription renews on/ });
    expect(mail.text).toMatch(/cancel/i);
    await cron();
    expect(await fakes.emailsMatching(acc.email, /subscription renews on/)).toHaveLength(1);
  });

  test("deleting the account cancels the subscription at Paddle first; if that fails, nothing is deleted", async ({ page, account, sql, subscribe, fakes }) => {
    const { acc, subscriptionId } = await member(account, sql, subscribe);
    await fakes.fail({ service: "paddle", match: subscriptionId, status: 503 });
    await page.goto("/settings");
    await page.getByLabel(/Type "DELETE"/).fill("DELETE");
    await page.getByRole("button", { name: "Delete my account" }).click();
    await expect(page.getByText("We couldn't cancel your subscription just now")).toBeVisible();
    expect(await sql`select 1 from users where id = ${acc.id}`).toHaveLength(1);

    await fakes.heal(subscriptionId);
    await page.getByLabel(/Type "DELETE"/).fill("DELETE");
    await page.getByRole("button", { name: "Delete my account" }).click();
    await page.waitForURL("**/?deleted=1");
    expect(await sql`select 1 from users where id = ${acc.id}`).toHaveLength(0);
    expect((await fakes.subscription(subscriptionId)).status).toBe("canceled");
  });
});
