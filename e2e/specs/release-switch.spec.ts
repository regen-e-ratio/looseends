import { test, expect, uniqueEmail } from "../support/fixtures";
import type postgres from "postgres";

/** Two contacts on an account (inserted directly: the contacts spec covers adding them through the page). */
async function contacts(sql: postgres.Sql, userId: string) {
  const anna = uniqueEmail("anna");
  const bob = uniqueEmail("bob");
  await sql`insert into recipients (user_id, name, email, created_at) values
    (${userId}, 'Anna Example', ${anna}, now() - interval '1 hour'),
    (${userId}, 'Bob Example', ${bob}, now() - interval '1 hour')`;
  return { anna, bob };
}

/** Pays (the fake Paddle sends the webhooks), which turns the switch on because there are contacts. */
function useSwitchOn(subscribe: (a: { id: string; email: string }) => Promise<unknown>, sql: postgres.Sql) {
  return async (acc: { id: string; email: string }) => {
    await subscribe(acc);
    await expect.poll(async () => (await sql`select switch_enabled from users where id = ${acc.id}`)[0].switch_enabled).toBe(true);
  };
}

const releaseMails = /vault has been released|left important information for you/;

test.describe("release switch: check-in mode", () => {
  test("the whole life of a switch: settings, reminder, one-click check-in, release, contact view, revoke", async ({ page, account, newPage, fakes, sql, cron, subscribe }) => {
    const switchOn = useSwitchOn(subscribe, sql);
    const acc = await account({ name: "Joana Example" });
    const { anna, bob } = await contacts(sql, acc.id);
    await switchOn(acc);
    await page.goto("/vault?new=subscription");
    await page.getByLabel("Service", { exact: true }).fill("Netflix");
    await page.getByRole("button", { name: "Add to vault" }).click();
    await expect(page.getByText("✓ Saved")).toBeVisible();

    // Settings: a 7-day interval and 3 days to respond; a test reminder arrives.
    await page.goto("/settings");
    await expect(page.getByLabel(/Switch is on/)).toBeChecked(); // paying turned it on
    await page.getByLabel("Ask me to check in every").selectOption("7");
    await page.getByLabel("If I don't respond, release after").selectOption("3");
    await page.getByRole("button", { name: "Save switch settings" }).click();
    await expect(page.getByText("Saved. Your timer starts from today.")).toBeVisible();
    let mark = await fakes.mark(acc.email);
    await page.getByRole("button", { name: "Send me a test reminder email" }).click();
    await expect(page.getByText("Test reminder sent")).toBeVisible();
    await fakes.waitForEmail(acc.email, { after: mark, subject: /^\[Test\] Please confirm/ });
    await page.goto("/dashboard");
    await expect(page.getByText("Your switch is active")).toBeVisible();

    // Nothing is due yet.
    await cron();
    expect((await sql`select switch_status from users where id = ${acc.id}`)[0].switch_status).toBe("active");

    // 8 days pass: a reminder with a one-click link that works in a signed-out browser.
    await sql`update users set last_check_in_at = now() - interval '8 days' where id = ${acc.id}`;
    mark = await fakes.mark(acc.email);
    await cron();
    const reminder = await fakes.waitForEmail(acc.email, { after: mark, subject: /^Please confirm you're OK/ });
    const mail = await newPage();
    await mail.goto(fakes.link(reminder, "/check-in"));
    await mail.getByRole("button", { name: "I'm OK" }).click();
    await expect(mail.getByRole("heading", { name: /you're checked in/ })).toBeVisible();
    expect((await sql`select switch_status from users where id = ${acc.id}`)[0].switch_status).toBe("active");

    // Opening the app also counts as checking in, even during the reminders.
    await sql`update users set last_check_in_at = now() - interval '8 days' where id = ${acc.id}`;
    await cron();
    expect((await sql`select switch_status from users where id = ${acc.id}`)[0].switch_status).toBe("warning");
    await page.goto("/dashboard");
    await expect(page.getByText("Your switch is active")).toBeVisible();
    const [fresh] = await sql`select switch_status, extract(epoch from now() - last_check_in_at)::int as age from users where id = ${acc.id}`;
    expect(fresh.switch_status).toBe("active");
    expect(fresh.age).toBeLessThan(60);

    // Missing everything: reminders, no duplicates the same day, then the release.
    await sql`update users set last_check_in_at = now() - interval '8 days' where id = ${acc.id}`;
    await cron();
    mark = await fakes.mark(acc.email);
    await cron();
    expect(await fakes.mark(acc.email), "no second reminder the same day").toBe(mark);
    await sql`update users set warning_started_at = now() - interval '1 day', last_reminder_at = now() - interval '1 day' where id = ${acc.id}`;
    await cron();
    await fakes.waitForEmail(acc.email, { after: mark, subject: /^Please confirm you're OK/ });
    await sql`update users set warning_started_at = now() - interval '4 days', last_reminder_at = now() - interval '1 day' where id = ${acc.id}`;
    // Vercel can deliver a cron twice at once: still exactly one email per contact.
    await Promise.all([cron(), cron()]);
    await cron();
    expect((await sql`select switch_status from users where id = ${acc.id}`)[0].switch_status).toBe("triggered");
    for (const who of [anna, bob]) {
      await fakes.waitForEmail(who, { subject: releaseMails });
      expect(await fakes.emailsMatching(who, releaseMails), `one release email to ${who}`).toHaveLength(1);
    }
    const annaMail = (await fakes.emailsMatching(anna, releaseMails))[0];
    expect(annaMail.text).toContain("not responded to repeated check-in reminders");

    // A contact added after the release gets nothing.
    const carol = uniqueEmail("carol");
    await page.goto("/contacts/new");
    await page.getByLabel("Name", { exact: true }).fill("Carol Example");
    await page.getByLabel("Email", { exact: true }).fill(carol);
    await page.getByRole("button", { name: "Add contact" }).click();
    await page.waitForURL("**/contacts?saved=1");
    await cron();
    expect(await fakes.emailsMatching(carol, releaseMails)).toHaveLength(0);

    // Anna's view.
    const annaLink = fakes.link(annaMail, "/access/");
    const view = await newPage();
    await view.goto(annaLink);
    await expect(view.getByRole("heading", { name: "Information from Joana Example" })).toBeVisible();
    await expect(view.getByText("Netflix").first()).toBeVisible();
    expect((await view.request.get(annaLink)).headers()["x-robots-tag"] ?? "").toMatch(/noindex/);

    // The owner is back: revoking ends the contacts' access at once.
    await page.goto("/dashboard");
    await expect(page.getByText("Your vault has been released")).toBeVisible();
    await page.getByRole("button", { name: /revoke access/ }).click();
    await expect(page.getByText("Your switch is active")).toBeVisible();
    await view.goto(annaLink);
    await expect(view.getByRole("heading", { name: /link isn.t valid/ })).toBeVisible();
  });

  test("nothing is released while reminders can't be delivered", async ({ account, fakes, sql, cron, subscribe }) => {
    const switchOn = useSwitchOn(subscribe, sql);
    const acc = await account();
    const { anna } = await contacts(sql, acc.id);
    await switchOn(acc);
    await sql`update users set check_in_interval_days = 7, grace_period_days = 3, last_check_in_at = now() - interval '30 days' where id = ${acc.id}`;
    await fakes.fail({ service: "resend", match: acc.email, status: 500 });
    await cron();
    await sql`update users set warning_started_at = now() - interval '20 days' where id = ${acc.id}`;
    await cron();
    await cron();
    let [u] = await sql`select switch_status, last_reminder_at from users where id = ${acc.id}`;
    expect(u.switch_status).toBe("warning");
    expect(u.last_reminder_at).toBeNull();
    expect(await fakes.emailsMatching(anna, releaseMails)).toHaveLength(0);

    // Email works again: the first delivered reminder starts the grace period, so there is still time.
    await fakes.heal(acc.email);
    await cron();
    await fakes.waitForEmail(acc.email, { subject: /^Please confirm you're OK/ });
    [u] = await sql`select switch_status, extract(epoch from now() - warning_started_at)::int as since from users where id = ${acc.id}`;
    expect(u.switch_status).toBe("warning");
    expect(u.since).toBeLessThan(120);
    expect(await fakes.emailsMatching(anna, releaseMails)).toHaveLength(0);
  });

  test("a contact whose release email fails gets it on a later run; the others aren't held up", async ({ account, fakes, sql, cron, subscribe }) => {
    const switchOn = useSwitchOn(subscribe, sql);
    const acc = await account();
    const { anna, bob } = await contacts(sql, acc.id);
    await switchOn(acc);
    await fakes.fail({ service: "resend", match: bob, status: 500 });
    await sql`update users set switch_status = 'warning', grace_period_days = 3, warning_started_at = now() - interval '4 days', last_reminder_at = now() - interval '1 day' where id = ${acc.id}`;
    await cron();
    await fakes.waitForEmail(anna, { subject: releaseMails });
    expect(await fakes.emailsMatching(bob, releaseMails)).toHaveLength(0);
    await fakes.heal(bob);
    await cron();
    expect(await fakes.emailsMatching(bob, releaseMails), "not retried within 15 minutes").toHaveLength(0);
    await sql`update recipients set release_attempt_at = now() - interval '16 minutes' where email = ${bob}`;
    await cron();
    const bobMail = await fakes.waitForEmail(bob, { subject: releaseMails });
    expect(fakes.link(bobMail, "/access/")).toBeTruthy();
    expect(await fakes.emailsMatching(anna, releaseMails), "Anna isn't emailed twice").toHaveLength(1);
  });

  test("a check-in link only works for its own account and only while it's current", async ({ account, newPage, fakes, sql, cron, subscribe }) => {
    const switchOn = useSwitchOn(subscribe, sql);
    const acc = await account();
    await contacts(sql, acc.id);
    await switchOn(acc);
    await sql`update users set check_in_interval_days = 7, last_check_in_at = now() - interval '8 days' where id = ${acc.id}`;
    await cron();
    const link = fakes.link(await fakes.waitForEmail(acc.email, { subject: /^Please confirm you're OK/ }), "/check-in");
    const p = await newPage();
    expect(link).toMatch(/[?&]t=/);
    await p.goto(link.replace(/([?&]t=)[^&]+/, "$1forged"));
    await p.getByRole("button", { name: "I'm OK" }).click();
    await expect(p.getByRole("heading", { name: "This check-in link is no longer valid" })).toBeVisible();
    await p.goto(link.replace(/([?&]u=)[^&]+/, "$100000000-0000-0000-0000-000000000000"));
    await p.getByRole("button", { name: "I'm OK" }).click();
    await expect(p.getByRole("heading", { name: "This check-in link is no longer valid" })).toBeVisible();
    await p.goto(link);
    await p.getByRole("button", { name: "I'm OK" }).click();
    await expect(p.getByRole("heading", { name: /you're checked in/ })).toBeVisible();
  });
});

test.describe("release switch: claim mode", () => {
  test("a contact claims; the owner rejects; a second claim expires and releases to everyone", async ({ page, account, newPage, fakes, sql, cron, subscribe }) => {
    const switchOn = useSwitchOn(subscribe, sql);
    const acc = await account({ name: "Joana Example" });
    const { anna, bob } = await contacts(sql, acc.id);
    await switchOn(acc);

    await page.goto("/settings");
    await page.getByRole("radio", { name: /Contacts can claim/ }).check();
    await expect(page.getByText("Saving will email 2 contacts their personal link")).toBeVisible();
    await page.getByRole("button", { name: "Save switch settings" }).click();
    await expect(page.getByText("We emailed 2 contacts their personal link")).toBeVisible();
    await expect(page.getByRole("radio", { name: /Contacts can claim/ })).toBeChecked();
    expect((await sql`select grace_period_days from users where id = ${acc.id}`)[0].grace_period_days).toBeGreaterThanOrEqual(7);
    const annaClaim = fakes.link(await fakes.waitForEmail(anna, { subject: "named you as a trusted contact" }), "/claim/");
    const bobClaim = fakes.link(await fakes.waitForEmail(bob, { subject: "named you as a trusted contact" }), "/claim/");
    await cron();
    expect((await sql`select switch_status from users where id = ${acc.id}`)[0].switch_status, "claim mode never starts on its own").toBe("active");

    // Opening the link changes nothing; pressing the button asks for access and tells the owner.
    const claim = await newPage();
    await claim.goto(annaClaim);
    await expect(claim.getByRole("heading", { name: /Request access to Joana Example/ })).toBeVisible();
    expect((await sql`select switch_status from users where id = ${acc.id}`)[0].switch_status).toBe("active");
    let mark = await fakes.mark(acc.email);
    await claim.getByRole("button", { name: "Request access" }).click();
    await expect(claim.getByRole("heading", { name: "Your request has been sent" })).toBeVisible();
    await fakes.waitForEmail(acc.email, { after: mark, subject: /Anna Example requested access/ });

    // The owner opening the app doesn't cancel it; Bob sees a request is open.
    await page.goto("/dashboard");
    await expect(page.getByText("Anna Example requested access to your vault")).toBeVisible();
    expect((await sql`select switch_status from users where id = ${acc.id}`)[0].switch_status).toBe("warning");
    const bobPage = await newPage();
    await bobPage.goto(bobClaim);
    await expect(bobPage.getByRole("heading", { name: "A request is already open" })).toBeVisible();

    // Rejecting tells Anna.
    mark = await fakes.mark(anna);
    await page.getByRole("button", { name: /reject this request/ }).click();
    await page.waitForURL("**/dashboard?rejected=1");
    await fakes.waitForEmail(anna, { after: mark, subject: "Joana Example responded to your request" });

    // A second claim: reminders, then expiry releases to everyone.
    await claim.goto(annaClaim);
    await claim.getByRole("button", { name: "Request access" }).click();
    await expect(claim.getByRole("heading", { name: "Your request has been sent" })).toBeVisible();
    mark = await fakes.mark(acc.email);
    // Reminders every 1–3 days depending on the grace period (14 days here: every 3 days).
    await sql`update users set last_reminder_at = now() - interval '3 days' where id = ${acc.id}`;
    await cron();
    await fakes.waitForEmail(acc.email, { after: mark, subject: /^Reminder: Anna Example requested access/ });
    await sql`update users set warning_started_at = now() - (grace_period_days + 1) * interval '1 day', last_reminder_at = now() - interval '1 day' where id = ${acc.id}`;
    await cron();
    const bobRelease = await fakes.waitForEmail(bob, { subject: releaseMails });
    expect(bobRelease.text).toContain("asked for access");
    await claim.goto(annaClaim);
    await expect(claim.getByRole("heading", { name: "The information has been released" })).toBeVisible();

    // Revoked and back to check-ins: claim links stop working.
    await page.goto("/dashboard");
    await page.getByRole("button", { name: /revoke access/ }).click();
    await page.goto("/settings");
    await page.getByRole("radio", { name: /Periodic check-ins/ }).check();
    await page.getByRole("button", { name: "Save switch settings" }).click();
    await expect(page.getByText("Saved. Your timer starts from today.")).toBeVisible();
    await claim.goto(annaClaim);
    await expect(claim.getByRole("heading", { name: "This link isn't valid" })).toBeVisible();
  });

  test("a contact can claim at most 3 times a day", async ({ page, account, newPage, fakes, sql, subscribe }) => {
    const switchOn = useSwitchOn(subscribe, sql);
    const acc = await account({ name: "Owner" });
    const { anna } = await contacts(sql, acc.id);
    await switchOn(acc);
    await page.goto("/settings");
    await page.getByRole("radio", { name: /Contacts can claim/ }).check();
    await page.getByRole("button", { name: "Save switch settings" }).click();
    await expect(page.getByText(/We emailed 2 contacts/)).toBeVisible();
    const link = fakes.link(await fakes.waitForEmail(anna, { subject: "named you as a trusted contact" }), "/claim/");
    const claim = await newPage();
    for (let i = 0; i < 3; i++) {
      await claim.goto(link);
      await claim.getByRole("button", { name: "Request access" }).click();
      await expect(claim.getByRole("heading", { name: "Your request has been sent" })).toBeVisible();
      await page.goto("/dashboard");
      await page.getByRole("button", { name: /reject this request/ }).click();
      await page.waitForURL("**/dashboard?rejected=1");
    }
    await claim.goto(link);
    await claim.getByRole("button", { name: "Request access" }).click();
    await expect(claim.getByRole("heading", { name: "Your request has been sent" })).toHaveCount(0);
    expect((await sql`select switch_status from users where id = ${acc.id}`)[0].switch_status).toBe("active");
  });
});
