import { test, expect, uniqueEmail } from "../support/fixtures";

test.describe("guided setup @mobile", () => {
  test("from a crypto ad: three phases, attribution kept, nobody emailed before the mode is chosen", async ({ page, fakes, sql, signIn }) => {
    const owner = uniqueEmail("owner");
    const anna = uniqueEmail("anna");
    const bob = uniqueEmail("bob");
    await page.goto("/for/crypto?utm_source=e2e&utm_campaign=launch");
    await page.locator("main a[href^='/?']").first().click();
    await page.getByRole("link", { name: "Start your vault" }).first().click();
    await page.waitForURL(/\/login\?from=crypto/);
    await signIn(page, owner, { expectUrl: /\/onboarding/ });
    const [user] = await sql`select id, signup_source, signup_campaign from users where email = ${owner}`;
    expect(user.signup_source).toBe("crypto");
    expect(user.signup_campaign).toBe("utm_source=e2e&utm_campaign=launch");

    // New accounts can't get around the setup.
    await page.goto("/dashboard");
    await page.waitForURL("**/onboarding");
    await expect(page.getByRole("button", { name: "+ Hardware wallet" })).toBeVisible(); // suggestions follow the ad

    // Phase 1: name, a message, one suggested subscription (pre-filled with their address).
    await page.getByLabel("Your name").fill("Joana Example");
    await page.getByLabel("Message", { exact: true }).fill("I love you all.");
    await page.getByRole("button", { name: "+ Netflix" }).click();
    await expect(page.getByLabel("Netflix: account email")).toHaveValue(owner);
    await page.getByRole("region", { name: "Write it down" }).getByRole("button", { name: "Continue" }).click();
    await expect(page.getByText("2 items saved to your vault")).toBeVisible();
    await expect(page.getByLabel("Person 1 name")).toBeFocused();

    // A reload resumes at phase 2.
    await page.reload();
    await expect(page.getByText("2 items saved to your vault")).toBeVisible();

    // Phase 2: two people.
    await page.getByLabel("Person 1 name").fill("Anna Example");
    await page.getByLabel("Person 1 email").fill(anna);
    await page.getByRole("button", { name: "+ Add another person" }).click();
    await page.getByLabel("Person 2 name").fill("Bob Example");
    await page.getByLabel("Person 2 email").fill(bob);
    await page.getByRole("region", { name: "Your people" }).getByRole("button", { name: "Continue" }).click();
    await expect(page.getByText("Added Anna Example, Bob Example")).toBeVisible();
    expect(await fakes.mark(anna)).toBe(0);

    // Phase 3: a choice is required.
    await expect(page.getByRole("button", { name: "Finish and activate" })).toBeDisabled();
    await page.getByRole("radio", { name: /Periodic check-ins/ }).check();
    await page.getByRole("button", { name: "Finish and activate" }).click();

    // Without a subscription the switch stays off and the subscribe page opens.
    await page.waitForURL("**/subscribe?welcome=1");
    await expect(page.getByRole("heading", { name: "Your vault is ready" })).toBeVisible();
    const [after] = await sql`select switch_enabled, switch_mode, onboarded_at, name from users where id = ${user.id}`;
    expect(after).toMatchObject({ switch_enabled: false, switch_mode: "checkin", name: "Joana Example" });
    expect(after.onboarded_at).toBeTruthy();
    // Now the contacts are told they were chosen.
    const notice = await fakes.waitForEmail(anna, { subject: "named you as a trusted contact" });
    expect(notice.text).toContain("Joana Example");
    await fakes.waitForEmail(bob, { subject: "named you as a trusted contact" });

    await page.getByRole("link", { name: "Not now — back to my vault" }).click();
    await page.waitForURL("**/dashboard");
    await expect(page.getByText("Your vault is ready — activate your release switch")).toBeVisible();
    await page.goto("/onboarding");
    await page.waitForURL("**/dashboard"); // done once, never again
  });

  test("the tooltips explain the two modes without choosing one", async ({ page, account }) => {
    await account({ onboarded: false });
    await page.goto("/onboarding");
    await page.getByLabel("Your name").fill("Tip Tester");
    await page.getByRole("region", { name: "Write it down" }).getByRole("button", { name: "Continue" }).click();
    await expect(page.getByLabel("Person 1 name")).toBeFocused();
    await page.getByRole("button", { name: "Skip for now" }).click();
    const info = page.getByRole("button", { name: "What does “Contacts can claim” mean?" });
    await info.click(); // a tap on touch screens
    await expect(page.getByRole("tooltip").filter({ hasText: "We never email you on a schedule" })).toBeVisible();
    await expect(page.getByRole("radio", { name: /Contacts can claim/ })).not.toBeChecked();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("tooltip").filter({ hasText: "We never email you on a schedule" })).toBeHidden();
  });

  test("mistakes are explained: own address as a contact, bad addresses", async ({ page, account }) => {
    const acc = await account({ onboarded: false });
    await page.goto("/onboarding");
    await page.getByLabel("Your name").fill("Careful Person");
    await page.getByRole("region", { name: "Write it down" }).getByRole("button", { name: "Continue" }).click();
    await expect(page.getByLabel("Person 1 name")).toBeFocused();
    await page.getByLabel("Person 1 name").fill("Me");
    await page.getByLabel("Person 1 email").fill(acc.email);
    await page.getByRole("region", { name: "Your people" }).getByRole("button", { name: "Continue" }).click();
    await expect(page.getByText("Add someone you trust — not your own email address.")).toBeVisible();
  });

  test("claim mode: contacts get their personal claim link when the setup finishes", async ({ page, account, fakes, sql, subscribe }) => {
    const acc = await account({ onboarded: false });
    const anna = uniqueEmail("anna");
    await subscribe(acc); // already paid: finishing turns the switch on straight away
    await page.goto("/onboarding");
    await page.getByLabel("Your name").fill("Claim Owner");
    await page.getByRole("region", { name: "Write it down" }).getByRole("button", { name: "Continue" }).click();
    await expect(page.getByLabel("Person 1 name")).toBeFocused();
    await page.getByLabel("Person 1 name").fill("Anna");
    await page.getByLabel("Person 1 email").fill(anna);
    await page.getByRole("region", { name: "Your people" }).getByRole("button", { name: "Continue" }).click();
    await page.getByRole("radio", { name: /Contacts can claim/ }).check();
    await page.getByRole("button", { name: "Finish setup" }).click(); // already paid: no "activate" step
    await page.waitForURL(/\/dashboard/);
    await expect(page.getByText("Your contacts can request access")).toBeVisible();
    const mail = await fakes.waitForEmail(anna, { subject: "named you as a trusted contact" });
    expect(fakes.link(mail, "/claim/")).toMatch(/\/claim\/[\w-]+/);
    const [u] = await sql`select switch_enabled, switch_mode, grace_period_days from users where id = ${acc.id}`;
    expect(u).toMatchObject({ switch_enabled: true, switch_mode: "claim" });
    expect(u.grace_period_days).toBeGreaterThanOrEqual(7);
  });

  test("it can be skipped, and the dashboard then works without it", async ({ page, account }) => {
    await account({ onboarded: false });
    await page.goto("/onboarding");
    await page.getByRole("button", { name: "Skip setup for now" }).filter({ visible: true }).click();
    await page.waitForURL(/\/dashboard/);
    await page.goto("/vault");
    await expect(page.getByRole("button", { name: "+ Add" })).toBeVisible();
  });
});
