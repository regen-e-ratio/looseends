import type { Page } from "@playwright/test";
import type { Sql } from "postgres";
import { test, expect, uniqueEmail, uniquePhone } from "../support/fixtures";

const card = (page: Page) => page.locator("#sign-in");
const row = (page: Page, text: string) => card(page).getByTestId("sign-in-method").filter({ hasText: text });
const methods = async (sql: Sql, userId: string) =>
  (await sql`select kind || ':' || value as m from user_identities where user_id = ${userId} order by created_at`).map((r) => r.m as string);

/** "+351 912 345 678" for "+351912345678": how people actually type a number. */
const spaced = (phone: string) => `${phone.slice(0, 4)} ${phone.slice(4, 7)} ${phone.slice(7, 10)} ${phone.slice(10)}`;

test.describe("sign-in methods @mobile", () => {
  test("adding a second email: confirmation link, wrong account, signed out, single use, notices", async ({ page, account, newPage, signIn, fakes, sql }) => {
    const acc = await account();
    const second = uniqueEmail("second");
    const otherPage = await newPage();
    const other = await account({ page: otherPage });

    await page.goto("/settings");
    await expect(card(page).getByTestId("sign-in-method")).toHaveCount(1);
    await expect(row(page, acc.email).getByText("Primary", { exact: true })).toBeVisible();

    // An address that's already another account's can't be added, and nothing is sent to it.
    const otherMark = await fakes.mark(other.email);
    await card(page).getByRole("button", { name: "Add an email address" }).click();
    await card(page).getByLabel("New email address").fill(other.email);
    await card(page).getByRole("button", { name: "Send confirmation link" }).click();
    await expect(card(page).getByText("used by another Loose Ends account")).toBeVisible();
    expect(await fakes.emailsMatching(other.email, /Confirm your email/, otherMark)).toHaveLength(0);

    // A real one gets a link (typed in capitals with spaces); nothing is added until it's used.
    await card(page).getByLabel("New email address").fill(`  ${second.toUpperCase()} `);
    await card(page).getByRole("button", { name: "Send confirmation link" }).click();
    await expect(card(page).getByText(`We sent a confirmation link to ${second}`)).toBeVisible();
    const link = fakes.link(await fakes.waitForEmail(second, { subject: /Confirm your email/ }), "/auth/confirm-email");
    expect(await methods(sql, acc.id)).toEqual([`email:${acc.email}`]);

    // A link scanner opening it doesn't confirm it.
    expect((await fetch(link)).status).toBe(200);
    expect(await methods(sql, acc.id)).toEqual([`email:${acc.email}`]);

    // Another signed-in account can't use it.
    await otherPage.goto(link);
    await expect(otherPage.getByText("Wrong account")).toBeVisible();
    await expect(otherPage.getByRole("button", { name: /^Add / })).toHaveCount(0);

    // Signed out: sign in first, then come back to it.
    const fresh = await newPage();
    await fresh.goto(link);
    await expect(fresh.getByText("Sign in to confirm")).toBeVisible();
    await fresh.getByRole("link", { name: "Sign in" }).click();
    await fresh.waitForURL(/\/login\?next=/);
    const before = { first: await fakes.mark(acc.email), second: await fakes.mark(second) };
    await signIn(fresh, acc.email, { expectUrl: /\/auth\/confirm-email\?token=/ });
    await fresh.getByRole("button", { name: `Add ${second}` }).click();
    await fresh.waitForURL(/\/settings\?emailAdded=1/);
    await expect(fresh.getByText("Email address added")).toBeVisible();
    expect(await methods(sql, acc.id)).toEqual([`email:${acc.email}`, `email:${second}`]);

    // Both addresses hear about it.
    await fakes.waitForEmail(acc.email, { after: before.first, subject: /sign-in methods changed/ });
    await fakes.waitForEmail(second, { after: before.second, subject: /sign-in methods changed/ });

    // The link works once.
    await fresh.goto(link);
    await expect(fresh.getByText("We couldn't add this address")).toBeVisible();

    // The second address opens the same account, and test reminders go to both.
    const viaSecond = await newPage();
    await signIn(viaSecond, second, { expectUrl: /\/dashboard/ });
    await viaSecond.goto("/settings");
    await expect(row(viaSecond, acc.email).getByText("Primary", { exact: true })).toBeVisible();
    const marks = { first: await fakes.mark(acc.email), second: await fakes.mark(second) };
    await viaSecond.getByRole("button", { name: "Send me a test reminder email" }).click();
    await expect(viaSecond.getByText("Test reminder sent")).toBeVisible();
    await fakes.waitForEmail(acc.email, { after: marks.first, subject: /\[Test\] Please confirm/ });
    await fakes.waitForEmail(second, { after: marks.second, subject: /\[Test\] Please confirm/ });

    // Your own second address can't be a trusted contact.
    await viaSecond.goto("/contacts/new");
    await viaSecond.getByLabel("Name", { exact: true }).fill("Me again");
    await viaSecond.getByLabel("Email", { exact: true }).fill(second);
    await viaSecond.getByRole("button", { name: "Add contact" }).click();
    await expect(viaSecond.getByText("This is your own email")).toBeVisible();
  });

  test("making another address primary, then removing the old one", async ({ page, account, newPage, signIn, fakes, sql }) => {
    const acc = await account();
    const second = uniqueEmail("second");
    await sql`insert into user_identities (user_id, kind, value) values (${acc.id}, 'email', ${second})`;

    await page.goto("/settings");
    await row(page, second).getByRole("button", { name: "Make primary" }).click();
    await expect(page.getByText("Primary address changed")).toBeVisible();
    expect((await sql`select email from users where id = ${acc.id}`)[0].email).toBe(second);
    await page.reload();
    await expect(row(page, second).getByText("Primary", { exact: true })).toBeVisible();
    await expect(row(page, second).getByRole("button", { name: "Remove" })).toHaveCount(0); // the primary can't be removed

    const mark = await fakes.mark(acc.email);
    await row(page, acc.email).getByRole("button", { name: "Remove" }).click();
    await expect(page.getByText("Removed.")).toBeVisible();
    expect(await methods(sql, acc.id)).toEqual([`email:${second}`]);
    await fakes.waitForEmail(acc.email, { after: mark, subject: /sign-in methods changed/ }); // the removed address is told too

    // The removed address now starts a brand-new account.
    const elsewhere = await newPage();
    await signIn(elsewhere, acc.email, { expectUrl: /\/onboarding/ });
    expect((await sql`select id from users where email = ${acc.email}`)[0].id).not.toBe(acc.id);
  });

  test("adding a phone: country code, wrong code, right code, then signing in with it", async ({ page, account, newPage, fakes, sql }) => {
    const acc = await account();
    const phone = uniquePhone();

    await page.goto("/settings");
    await page.getByRole("button", { name: "Add a phone number (WhatsApp)" }).click();
    await page.getByLabel("Phone number").fill("12345");
    await page.getByRole("button", { name: "Send code on WhatsApp" }).click();
    await expect(page.getByText("with its country code").first()).toBeVisible();

    await page.getByLabel("Phone number").fill(spaced(phone));
    await page.getByRole("button", { name: "Send code on WhatsApp" }).click();
    await expect(page.getByText("We sent a 6-digit code")).toBeVisible();
    const code = await fakes.waitForCode(phone);

    await page.getByLabel("Code").fill(code === "000000" ? "111111" : "000000");
    await page.getByRole("button", { name: "Add this number" }).click();
    await expect(page.getByText("That code is wrong or has expired")).toBeVisible();
    expect(await methods(sql, acc.id)).toEqual([`email:${acc.email}`]);

    await page.getByLabel("Code").fill(code);
    await page.getByRole("button", { name: "Add this number" }).click();
    await expect(page.getByText("was added")).toBeVisible();
    expect(await methods(sql, acc.id)).toEqual([`email:${acc.email}`, `phone:${phone}`]);
    const [stored] = await sql`select code_hash from phone_codes where phone = ${phone} order by created_at desc limit 1`;
    expect(stored?.code_hash ?? "").not.toContain(code); // only hashes are stored

    // The number now signs in to this account.
    const p = await newPage();
    await p.goto("/login");
    await p.getByRole("tab", { name: "Phone (WhatsApp)" }).click();
    const sent = (await fakes.messages(phone)).length;
    await p.getByLabel("Phone number").fill(phone);
    await p.getByRole("button", { name: "Send me a code on WhatsApp" }).click();
    await p.getByLabel("Code").fill(await fakes.waitForCode(phone, sent));
    await p.getByRole("button", { name: "Sign in" }).click();
    await p.waitForURL(/\/dashboard/);
  });

  test("a number on another account can't be added, and no code is sent", async ({ account, newPage, fakes, sql }) => {
    const owner = await account();
    const phone = uniquePhone();
    await sql`insert into user_identities (user_id, kind, value) values (${owner.id}, 'phone', ${phone})`;

    const page = await newPage();
    await account({ page });
    await page.goto("/settings");
    await page.getByRole("button", { name: "Add a phone number (WhatsApp)" }).click();
    await page.getByLabel("Phone number").fill(phone);
    await page.getByRole("button", { name: "Send code on WhatsApp" }).click();
    await expect(page.getByText("used by another Loose Ends account")).toBeVisible();
    expect(await fakes.messages(phone)).toHaveLength(0);
  });

  test("an account from before sign-in methods (no identity row) still signs in, and gets one", async ({ page, signIn, sql }) => {
    const email = uniqueEmail("old");
    const [{ id }] = await sql`insert into users (email) values (${email}) returning id`;
    expect(await methods(sql, id)).toEqual([]);
    await signIn(page, email, { expectUrl: /\/onboarding/ });
    expect(await methods(sql, id)).toEqual([`email:${email}`]);
  });
});

test.describe("profile and account @mobile", () => {
  test("changing your name: it's what contacts will see", async ({ page, account, sql }) => {
    const acc = await account({ name: "Old Name" });
    await page.goto("/settings");
    await expect(page.getByText(`Signed in as ${acc.email}`)).toBeVisible();
    const name = page.getByLabel("Your full name");
    await expect(name).toHaveValue("Old Name");

    await name.fill("   ");
    await name.evaluate((el) => (el.closest("form")!.noValidate = true));
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText("Please enter your name.")).toBeVisible();

    await name.fill("Maria  da Silva");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(async () => (await sql`select name from users where id = ${acc.id}`)[0].name).toMatch(/^Maria\s+da Silva$/);
    await page.reload();
    await expect(page.getByLabel("Your full name")).toHaveValue(/Maria\s+da Silva/);
  });

  test("deleting the account: needs DELETE typed, removes everything of yours and nothing of anyone else's", async ({ page, account, newPage, sql }) => {
    const acc = await account();
    const otherPage = await newPage();
    const other = await account({ page: otherPage });
    await sql`insert into user_identities (user_id, kind, value) values (${acc.id}, 'phone', ${uniquePhone()})`;
    await sql`insert into recipients (user_id, name, email) values (${acc.id}, 'Anna', ${uniqueEmail("anna")})`;

    await page.goto("/settings");
    const confirm = page.getByLabel(/Type "DELETE"/);
    await confirm.fill("delete please");
    await page.getByRole("button", { name: "Delete my account" }).click();
    await expect(page.getByText("Type DELETE to confirm.")).toBeVisible();
    expect((await sql`select count(*)::int n from users where id = ${acc.id}`)[0].n).toBe(1);

    await confirm.fill("DELETE");
    await page.getByRole("button", { name: "Delete my account" }).click();
    await page.waitForURL(/deleted=1/);
    for (const table of ["users", "user_identities", "recipients", "sessions", "phone_codes"]) {
      const col = table === "users" ? "id" : "user_id";
      expect((await sql`select count(*)::int n from ${sql(table)} where ${sql(col)} = ${acc.id}`)[0].n, table).toBe(0);
    }
    expect((await sql`select count(*)::int n from users where id = ${other.id}`)[0].n).toBe(1);

    // The old session is gone: private pages send you to sign in.
    await page.goto("/dashboard");
    await page.waitForURL(/\/login/);
  });
});
