import { test, expect, uniqueEmail } from "../support/fixtures";
import type { Page } from "@playwright/test";

async function addContact(page: Page, name: string, email: string) {
  await page.goto("/contacts/new");
  await page.getByLabel("Name", { exact: true }).fill(name);
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByRole("button", { name: "Add contact" }).click();
}

test.describe("trusted contacts @mobile", () => {
  test("adding a contact emails them that they were chosen", async ({ page, account, fakes }) => {
    const acc = await account({ name: "Joana Example" });
    const anna = uniqueEmail("anna");
    await addContact(page, "Anna Example", anna);
    await page.waitForURL("**/contacts?saved=1");
    await expect(page.getByText("Contact saved.")).toBeVisible();
    await expect(page.getByText("Anna Example")).toBeVisible();
    const mail = await fakes.waitForEmail(anna, { subject: "Joana Example named you as a trusted contact" });
    expect(mail.text).toContain(acc.email); // they can tell who it's from
    expect(mail.text).not.toMatch(/\/access\/|\/claim\//); // check-in mode: no link to anything yet
  });

  test("editing: a personal message is saved encrypted", async ({ page, account, sql }) => {
    const acc = await account();
    await addContact(page, "Anna Example", uniqueEmail("anna"));
    await page.waitForURL("**/contacts?saved=1");
    const [c] = await sql`select id from recipients where user_id = ${acc.id}`;
    await page.goto(`/contacts/${c.id}`);
    await page.getByLabel("Personal message").fill("Anna, you were the best sister.");
    await page.getByRole("button", { name: "Save changes" }).click();
    await page.waitForURL("**/contacts?saved=1");
    const [row] = await sql`select personal_message from recipients where id = ${c.id}`;
    expect(row.personal_message).toMatch(/^v2\./);
    await page.goto(`/preview/${c.id}`);
    await expect(page.getByText("Anna, you were the best sister.")).toBeVisible();
  });

  test("mistakes are explained: bad address, own address, the same person twice", async ({ page, account }) => {
    const acc = await account();
    const anna = uniqueEmail("anna");
    await addContact(page, "Anna", anna);
    await page.waitForURL("**/contacts?saved=1");
    await addContact(page, "Anna again", anna.toUpperCase());
    await expect(page.getByText("You already added this person.")).toBeVisible();
    await addContact(page, "Me", acc.email);
    await expect(page.getByText("This is your own email — add someone you trust instead.")).toBeVisible();
    await page.goto("/contacts/new");
    await page.getByLabel("Name", { exact: true }).fill("Nobody");
    await page.getByLabel("Email", { exact: true }).fill("not an address");
    await page.locator("form").filter({ has: page.getByRole("button", { name: "Add contact" }) }).evaluate((f: HTMLFormElement) => (f.noValidate = true));
    await page.getByRole("button", { name: "Add contact" }).click();
    await expect(page).toHaveURL(/\/contacts\/new/);
    await expect(page.getByText("Please enter a valid email")).toBeVisible();
  });

  test("the owner can choose not to email a contact", async ({ page, account, fakes }) => {
    await account();
    const quiet = uniqueEmail("quiet");
    await page.goto("/contacts/new");
    await page.getByLabel("Name", { exact: true }).fill("Quiet Person");
    await page.getByLabel("Email", { exact: true }).fill(quiet);
    await page.getByRole("checkbox", { name: /Let them know they've been added/ }).uncheck();
    await page.getByRole("button", { name: "Add contact" }).click();
    await page.waitForURL("**/contacts?saved=1");
    await page.waitForTimeout(1000);
    expect(await fakes.mark(quiet)).toBe(0);
  });

  test("removing a contact", async ({ page, account, sql }) => {
    const acc = await account();
    await addContact(page, "Temporary", uniqueEmail("tmp"));
    await page.waitForURL("**/contacts?saved=1");
    const [c] = await sql`select id from recipients where user_id = ${acc.id}`;
    await page.goto(`/contacts/${c.id}`);
    await page.getByRole("button", { name: "Remove" }).click(); // the confirm dialog is accepted
    await page.waitForURL(/\/contacts$/);
    await expect(page.getByText("Temporary")).toHaveCount(0);
    expect(await sql`select 1 from recipients where user_id = ${acc.id}`).toHaveLength(0);
  });

  test("when the email can't be sent, the contact is still saved and the owner is told", async ({ page, account, fakes, sql }) => {
    const acc = await account();
    const anna = uniqueEmail("anna");
    await fakes.fail({ service: "resend", match: anna, status: 500 });
    await addContact(page, "Anna", anna);
    await page.waitForURL("**/contacts?saved=1&notifyFailed=1");
    await expect(page.getByText("we couldn't email them to say you added them")).toBeVisible();
    expect(await sql`select 1 from recipients where user_id = ${acc.id}`).toHaveLength(1);
    await fakes.heal(anna);
  });

  test("an account holds at most 25 contacts", async ({ page, account, sql }) => {
    const acc = await account();
    await sql`insert into recipients (user_id, name, email) select ${acc.id}, 'Person ' || n, 'p' || n || '.' || ${acc.id} || '@example.com' from generate_series(1, 25) n`;
    await addContact(page, "One too many", uniqueEmail("26"));
    await expect(page.getByText("You can add up to 25 contacts.")).toBeVisible();
  });
});
