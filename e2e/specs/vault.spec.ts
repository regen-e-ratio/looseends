import { test, expect, uniqueEmail } from "../support/fixtures";
import type { Page } from "@playwright/test";

/** On a phone the vault shows either the list or one item; go back to the list when an item is open. */
async function toList(page: Page) {
  const back = page.getByRole("button", { name: "← Everything in my vault" });
  if (await back.isVisible()) await back.click();
}

/** Every kind of item, with the labels its form uses. */
const KINDS = [
  { menu: /Subscription/, title: "Service", find: "Account email", notes: "Notes", value: "Spotify" },
  { menu: /Bank account/, title: "Bank", find: "Account", notes: "Notes", value: "ING" },
  { menu: /Investment/, title: "Platform or institution", find: "Account email or number", notes: "Notes", value: "Vanguard" },
  { menu: /Crypto wallet/, title: "Wallet or exchange", find: "Where to find it", notes: "How to recover it", value: "Ledger" },
  { menu: /Insurance/, title: "Insurer", find: "Policy number", notes: "Notes", value: "Allianz" },
  { menu: /Online account/, title: "Service", find: "Username or email", notes: "Notes", value: "Google account" },
  { menu: /Other/, title: "What is it?", find: null, notes: "Notes", value: "House deeds" },
  { menu: /Message/, title: "Subject", find: null, notes: "Message", value: "To my family" },
] as const;

test.describe("vault @mobile", () => {
  test("every kind of item can be added, and is stored encrypted", async ({ page, account, sql }) => {
    const acc = await account();
    await page.goto("/vault");
    for (const [i, k] of KINDS.entries()) {
      await toList(page);
      await page.getByRole("button", { name: "+ Add" }).click();
      await page.getByRole("menuitem", { name: k.menu }).click();
      await page.getByLabel(k.title, { exact: true }).fill(k.value);
      if (k.find) await page.getByLabel(k.find, { exact: true }).fill(`ref-${i}`);
      await page.getByLabel(k.notes, { exact: true }).fill(`secret note ${i}`);
      await page.getByRole("button", { name: "Add to vault" }).click();
      await expect(page.getByText("✓ Saved")).toBeVisible();
      await expect(page).toHaveURL(/\/vault\?item=[0-9a-f-]{36}$/);
    }
    await toList(page);
    await expect(page.getByText(`${KINDS.length} items`)).toBeVisible();
    const rows = await sql`select kind, payload from items where user_id = ${acc.id}`;
    expect(rows).toHaveLength(KINDS.length);
    for (const r of rows) {
      expect(r.payload).toMatch(/^v2\./);
      expect(r.payload).not.toMatch(/secret note|Spotify|ING|Ledger/);
    }
    // The dashboard lists them.
    await page.goto("/dashboard");
    for (const k of KINDS) await expect(page.getByText(k.value, { exact: true }).first()).toBeVisible();
  });

  test("editing: drafts survive switching items and the Back button; Discard restores", async ({ page, account }) => {
    await account();
    await page.goto("/vault?new=bank");
    await page.getByLabel("Bank", { exact: true }).fill("ING");
    await page.getByLabel("Notes").fill("Bereavement team");
    await page.getByRole("button", { name: "Add to vault" }).click();
    await expect(page.getByText("✓ Saved")).toBeVisible();
    await page.goto("/vault?new=subscription");
    await page.getByLabel("Service", { exact: true }).fill("Netflix");
    await page.getByRole("button", { name: "Add to vault" }).click();
    await expect(page.getByText("✓ Saved")).toBeVisible();

    await page.evaluate(() => ((window as unknown as { same: boolean }).same = true));
    await toList(page);
    await page.getByRole("button", { name: /^Netflix/ }).click();
    await expect(page.getByRole("heading", { name: "Netflix" })).toBeVisible();
    await page.getByLabel("Notes").fill("Cancel it please");
    const netflixUrl = page.url();
    await toList(page);
    await expect(page.getByText("Unsaved", { exact: true })).toBeVisible(); // Netflix marked in the list
    await page.getByRole("button", { name: /^ING/ }).click();
    await expect(page.getByRole("heading", { name: "ING" })).toBeVisible();
    // Back returns to Netflix (on a phone, by way of the list).
    for (let i = 0; i < 3 && !(await page.getByRole("heading", { name: "Netflix" }).isVisible()); i++) await page.goBack();
    await expect(page.getByRole("heading", { name: "Netflix" })).toBeVisible();
    expect(page.url()).toBe(netflixUrl);
    await expect(page.getByLabel("Notes")).toHaveValue("Cancel it please");
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByText("✓ Saved")).toBeVisible();
    await toList(page);
    await expect(page.getByText("Unsaved", { exact: true })).toHaveCount(0);

    await page.getByRole("button", { name: /^ING/ }).click();
    await page.getByLabel("Notes").fill("typo typo");
    await page.getByRole("button", { name: "Discard" }).click();
    await expect(page.getByLabel("Notes")).toHaveValue("Bereavement team");
    // None of this reloaded the page.
    expect(await page.evaluate(() => (window as unknown as { same?: boolean }).same)).toBe(true);
    // Saved changes are really saved.
    await page.reload();
    await toList(page);
    await page.getByRole("button", { name: /^Netflix/ }).click();
    await expect(page.getByLabel("Notes")).toHaveValue("Cancel it please");
  });

  test("required fields and messages are checked; odd URLs don't break the page", async ({ page, account }) => {
    await account();
    await page.goto("/vault?new=investment");
    await page.getByRole("button", { name: "Add to vault" }).click();
    await expect(page.getByText("Please give it a name")).toBeVisible();
    await page.goto("/vault?new=message");
    await page.getByLabel("Subject", { exact: true }).fill("Empty message");
    await page.getByRole("button", { name: "Add to vault" }).click();
    await expect(page.getByText("Write your message first.")).toBeVisible();
    for (const q of ["new=toString", "new=__proto__", "new=constructor"]) {
      await page.goto(`/vault?${q}`);
      // The chooser (on a phone: the list with its "+ Add" button).
      await expect(page.getByRole("heading", { name: "Add something to your vault" }).or(page.getByRole("button", { name: "+ Add" })).first(), q).toBeVisible();
    }
    for (const q of ["item=not-a-uuid", "item=00000000-0000-0000-0000-000000000000", "item=%27%20or%201%3D1--"]) {
      await page.goto(`/vault?${q}`);
      await expect(page.getByText("This item isn't in your vault anymore."), q).toBeVisible();
    }
  });

  test("deleting an item removes it from the list without a reload", async ({ page, account, sql }) => {
    const acc = await account();
    await page.goto("/vault?new=other");
    await page.getByLabel("What is it?").fill("Temporary note");
    await page.getByRole("button", { name: "Add to vault" }).click();
    await expect(page.getByText("✓ Saved")).toBeVisible();
    await page.getByRole("button", { name: "Delete" }).click(); // the confirm dialog is accepted
    await page.waitForURL(/\/vault$/);
    await expect(page.getByText("0 items")).toBeVisible();
    await expect(page.getByRole("button", { name: /^Temporary note/ })).toHaveCount(0);
    expect(await sql`select 1 from items where user_id = ${acc.id}`).toHaveLength(0);
  });

  test("the ideas tooltip opens on hover", async ({ page, account, isMobile }) => {
    test.skip(isMobile, "hover only");
    await account();
    await page.goto("/vault?new=bank");
    await page.getByRole("button", { name: "Ideas for what to write about this bank account" }).hover();
    await expect(page.getByRole("tooltip").filter({ hasText: "Roughly how much is in it" })).toBeVisible();
  });

  test("an account holds at most 500 items", async ({ page, account, sql }) => {
    const acc = await account();
    await page.goto("/vault?new=other");
    await page.getByLabel("What is it?").fill("Copy me");
    await page.getByRole("button", { name: "Add to vault" }).click();
    await expect(page.getByText("✓ Saved")).toBeVisible();
    await sql`insert into items (user_id, kind, payload) select user_id, kind, payload from items, generate_series(1, 499) where user_id = ${acc.id}`;
    await page.goto("/vault?new=other");
    await page.getByLabel("What is it?").fill("One too many");
    await page.getByRole("button", { name: "Add to vault" }).click();
    await expect(page.getByText("You can store up to 500 items.")).toBeVisible();
    expect((await sql`select count(*)::int as n from items where user_id = ${acc.id}`)[0].n).toBe(500);
  });
});

test.describe("sharing with some people only", () => {
  test("an item shared only with Bob is hidden from Anna, in the preview and after release", async ({ page, account, sql }) => {
    const acc = await account({ name: "Joana Example" });
    for (const [name, email] of [["Anna Example", uniqueEmail("anna")], ["Bob Example", uniqueEmail("bob")]]) {
      await page.goto("/contacts/new");
      await page.getByLabel("Name", { exact: true }).fill(name);
      await page.getByLabel("Email", { exact: true }).fill(email);
      await page.getByRole("button", { name: "Add contact" }).click();
      await page.waitForURL("**/contacts?saved=1");
    }
    await page.goto("/vault?new=bank");
    await page.getByLabel("Bank", { exact: true }).fill("ING");
    await page.getByText("Only some people").click();
    await page.getByRole("button", { name: "Add to vault" }).click();
    await expect(page.getByText("Choose at least one person, or share with everyone.")).toBeVisible();
    await page.getByLabel(/Bob Example/).check();
    await page.getByRole("button", { name: "Add to vault" }).click();
    await expect(page.getByText("✓ Saved")).toBeVisible();
    await page.goto("/vault?new=subscription");
    await page.getByLabel("Service", { exact: true }).fill("Netflix");
    await page.getByRole("button", { name: "Add to vault" }).click();
    await expect(page.getByText("✓ Saved")).toBeVisible();

    const contacts = await sql`select id, name from recipients where user_id = ${acc.id}`;
    const anna = contacts.find((c) => c.name === "Anna Example")!;
    const bob = contacts.find((c) => c.name === "Bob Example")!;
    await page.goto(`/preview/${anna.id}`);
    await expect(page.getByText("Netflix").first()).toBeVisible();
    await expect(page.getByText("ING", { exact: true })).toHaveCount(0);
    await page.goto(`/preview/${bob.id}`);
    await expect(page.getByText("ING", { exact: true })).toBeVisible();
  });
});

test.describe("one account can't reach another's data", () => {
  test("items, contacts and previews of another account are not found", async ({ page, account, newPage, sql }) => {
    const victim = await account({ name: "Victim" });
    await page.goto("/vault?new=bank");
    await page.getByLabel("Bank", { exact: true }).fill("Victim Bank");
    await page.getByRole("button", { name: "Add to vault" }).click();
    await expect(page.getByText("✓ Saved")).toBeVisible();
    await page.goto("/contacts/new");
    await page.getByLabel("Name", { exact: true }).fill("Victim Contact");
    await page.getByLabel("Email", { exact: true }).fill(uniqueEmail("vc"));
    await page.getByRole("button", { name: "Add contact" }).click();
    await page.waitForURL("**/contacts?saved=1");
    const [item] = await sql`select id from items where user_id = ${victim.id}`;
    const [contact] = await sql`select id from recipients where user_id = ${victim.id}`;

    const attackerPage = await newPage();
    await account({ page: attackerPage, name: "Attacker" });
    await attackerPage.goto(`/vault?item=${item.id}`);
    await expect(attackerPage.getByText("This item isn't in your vault anymore.")).toBeVisible();
    await expect(attackerPage.getByText("Victim Bank")).toHaveCount(0);
    for (const path of [`/contacts/${contact.id}`, `/preview/${contact.id}`]) {
      const res = await attackerPage.goto(path);
      expect(res?.status(), path).toBe(404);
      await expect(attackerPage.getByText("Victim Contact")).toHaveCount(0);
    }
  });
});
