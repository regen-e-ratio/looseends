import { test, expect, uniqueEmail, uniquePhone } from "../support/fixtures";

test.describe("sign-in by email @mobile", () => {
  test("a new address creates an account and starts the guided setup", async ({ page, fakes, sql }) => {
    const email = uniqueEmail("new");
    await page.goto("/login");
    await page.getByLabel("Email address").fill(email);
    await page.getByRole("button", { name: "Email me a sign-in link" }).click();
    await expect(page.getByText("Check your email")).toBeVisible();
    await expect(page.getByText(email)).toBeVisible();

    const mail = await fakes.waitForEmail(email, { subject: /sign-in link/ });
    expect(mail.from).toContain("hello@looseends.test");
    expect(mail.html).toContain("/auth/verify?token=");
    await page.goto(fakes.link(mail, "/auth/verify"));
    await page.getByRole("button", { name: "Continue" }).click();
    await page.waitForURL("**/onboarding");

    const [user] = await sql`select id from users where email = ${email}`;
    expect(user).toBeTruthy();
    const cookie = (await page.context().cookies()).find((c) => c.name === "le_session");
    expect(cookie?.httpOnly).toBe(true);
    expect(cookie?.sameSite).toBe("Lax");
    expect(cookie?.value.length).toBeGreaterThan(30);
    const [session] = await sql`select token_hash from sessions where user_id = ${user.id}`;
    expect(session.token_hash).not.toBe(cookie?.value); // only the hash is stored
  });

  test("addresses are matched whatever their case or spaces", async ({ account, newPage, fakes }) => {
    const acc = await account();
    const other = await newPage();
    await other.goto("/login");
    const mark = await fakes.mark(acc.email);
    await other.getByLabel("Email address").fill(`  ${acc.email.toUpperCase()}  `);
    await other.getByRole("button", { name: "Email me a sign-in link" }).click();
    const mail = await fakes.waitForEmail(acc.email, { after: mark, subject: /sign-in link/ });
    await other.goto(fakes.link(mail, "/auth/verify"));
    await other.getByRole("button", { name: "Continue" }).click();
    await other.waitForURL(/\/dashboard/); // the same, already set-up account
  });

  test("opening the link doesn't use it up; pressing Continue does, once", async ({ page, fakes, newPage, request }) => {
    const email = uniqueEmail();
    await page.goto("/login");
    await page.getByLabel("Email address").fill(email);
    await page.getByRole("button", { name: "Email me a sign-in link" }).click();
    const link = fakes.link(await fakes.waitForEmail(email, { subject: /sign-in link/ }), "/auth/verify");
    // Email scanners open links before people do.
    expect((await request.get(link)).status()).toBe(200);
    await page.goto(link);
    await page.goto(link);
    await page.getByRole("button", { name: "Continue" }).click();
    await page.waitForURL("**/onboarding");
    const second = await newPage();
    await second.goto(link);
    await expect(second.getByRole("heading", { name: "This link has expired" })).toBeVisible();
  });

  test("expired and made-up links are refused", async ({ page, fakes, sql }) => {
    const email = uniqueEmail();
    await page.goto("/login");
    await page.getByLabel("Email address").fill(email);
    await page.getByRole("button", { name: "Email me a sign-in link" }).click();
    const link = fakes.link(await fakes.waitForEmail(email, { subject: /sign-in link/ }), "/auth/verify");
    await sql`update login_tokens set expires_at = now() - interval '1 minute' where email = ${email}`;
    await page.goto(link);
    await expect(page.getByRole("heading", { name: "This link has expired" })).toBeVisible();
    await page.goto("/auth/verify?token=not-a-real-token");
    await expect(page.getByRole("heading", { name: "This link has expired" })).toBeVisible();
    expect(await sql`select 1 from users where email = ${email}`).toHaveLength(0);
  });

  test("a bad address is explained", async ({ page }) => {
    await page.goto("/login");
    await page.getByLabel("Email address").fill("not-an-address@");
    await page.getByLabel("Email address").evaluate((el: HTMLInputElement) => (el.type = "text")); // past the browser's own check
    await page.getByRole("button", { name: "Email me a sign-in link" }).click();
    await expect(page.getByText("Please enter a valid email address.")).toBeVisible();
  });

  test("after signing in, you land where you were going", async ({ page, account, newPage, signIn }) => {
    const acc = await account();
    expect(page.url()).toBeTruthy();
    const p = await newPage();
    await p.goto("/settings");
    await expect(p).toHaveURL(/\/login/);
    await p.goto("/login?next=%2Fsettings");
    await signIn(p, acc.email, { expectUrl: /\/settings$/ });
    // Signed in, the sign-in page sends you on.
    await p.goto("/login");
    await expect(p).toHaveURL(/\/dashboard/);
  });

  test("outside addresses can't be used as the place to go next", async ({ page, account, signIn }) => {
    const acc = await account();
    await page.context().clearCookies();
    for (const next of ["https://evil.example/", "//evil.example/", "/\\evil.example"]) {
      await page.goto(`/login?next=${encodeURIComponent(next)}`);
      await signIn(page, acc.email, { expectUrl: /localhost:\d+\/dashboard$/ });
      await page.context().clearCookies();
    }
  });

  test("signing out ends the session on the server", async ({ page, account, sql }) => {
    const acc = await account();
    await page.goto("/dashboard");
    const cookie = (await page.context().cookies()).find((c) => c.name === "le_session")!;
    await page.getByRole("button", { name: "Sign out" }).click();
    await page.waitForURL((u) => u.pathname === "/");
    await page.goto("/dashboard");
    await expect(page).toHaveURL(/\/login/);
    // The old cookie doesn't work either (it was deleted on the server, not just in the browser).
    await page.context().addCookies([cookie]);
    await page.goto("/dashboard");
    await expect(page).toHaveURL(/\/login/);
    expect(await sql`select 1 from sessions where user_id = ${acc.id}`).toHaveLength(0);
  });

  test("when email can't be sent, people are told and can try again", async ({ page, fakes }) => {
    const email = uniqueEmail();
    await fakes.fail({ service: "resend", match: email, status: 500, times: 1 });
    await page.goto("/login");
    await page.getByLabel("Email address").fill(email);
    await page.getByRole("button", { name: "Email me a sign-in link" }).click();
    await expect(page.getByText("We couldn't send the email right now. Please try again in a moment.")).toBeVisible();
    await page.getByRole("button", { name: "Email me a sign-in link" }).click();
    await expect(page.getByText("Check your email")).toBeVisible();
    await fakes.waitForEmail(email, { subject: /sign-in link/ });
  });

  test("one address gets at most 5 links per 15 minutes", async ({ page, fakes }) => {
    const email = uniqueEmail();
    for (let i = 0; i < 5; i++) {
      await page.goto("/login");
      await page.getByLabel("Email address").fill(email);
      await page.getByRole("button", { name: "Email me a sign-in link" }).click();
      await expect(page.getByText("Check your email")).toBeVisible();
    }
    await page.goto("/login");
    await page.getByLabel("Email address").fill(email);
    await page.getByRole("button", { name: "Email me a sign-in link" }).click();
    await expect(page.getByText("Too many sign-in emails were requested. Please wait 15 minutes and try again.")).toBeVisible();
    expect(await fakes.mark(email)).toBe(5);
  });

  test("one network gets at most 20 sign-in requests an hour", async ({ page }) => {
    for (let i = 0; i < 20; i++) {
      await page.goto("/login");
      await page.getByLabel("Email address").fill(uniqueEmail("burst"));
      await page.getByRole("button", { name: "Email me a sign-in link" }).click();
      await expect(page.getByText("Check your email")).toBeVisible();
    }
    await page.goto("/login");
    await page.getByLabel("Email address").fill(uniqueEmail("burst"));
    await page.getByRole("button", { name: "Email me a sign-in link" }).click();
    await expect(page.getByText("Too many sign-in requests right now. Please wait a little and try again.")).toBeVisible();
  });
});

test.describe("sign-in by phone @mobile", () => {
  async function withPhone(sql: import("postgres").Sql, userId: string) {
    const phone = uniquePhone();
    await sql`insert into user_identities (user_id, kind, value) values (${userId}, 'phone', ${phone})`;
    return phone;
  }

  test("a WhatsApp code signs in to the account the number belongs to", async ({ page, account, newPage, fakes, sql }) => {
    const acc = await account();
    expect(page).toBeTruthy();
    const phone = await withPhone(sql, acc.id);
    const p = await newPage();
    await p.goto("/login");
    await p.getByRole("tab", { name: "Phone (WhatsApp)" }).click();
    // Typed the way people type numbers.
    await p.getByLabel("Phone number").fill(`${phone.slice(0, 4)} ${phone.slice(4, 7)} ${phone.slice(7, 10)} ${phone.slice(10)}`);
    await p.getByRole("button", { name: "Send me a code on WhatsApp" }).click();
    await expect(p.getByText("we sent it a 6-digit code on WhatsApp")).toBeVisible();
    const masked = await p.locator("strong", { hasText: "•••" }).innerText();
    expect(masked).not.toContain(phone.slice(5, 10)); // the number is masked on screen
    const code = await fakes.waitForCode(phone);
    const [{ code_hash }] = await sql`select code_hash from phone_codes where phone = ${phone}`;
    expect(code_hash).not.toContain(code);
    await p.getByLabel("Code").fill(code);
    await p.getByRole("button", { name: "Sign in" }).click();
    await p.waitForURL(/\/dashboard/);
    const [{ last_used_at }] = await sql`select last_used_at from user_identities where value = ${phone}`;
    expect(last_used_at).toBeTruthy();
  });

  test("an unknown number gets the same answer, and nothing is sent", async ({ page, fakes }) => {
    const phone = uniquePhone();
    await page.goto("/login");
    await page.getByRole("tab", { name: "Phone (WhatsApp)" }).click();
    await page.getByLabel("Phone number").fill(phone);
    await page.getByRole("button", { name: "Send me a code on WhatsApp" }).click();
    await expect(page.getByText("we sent it a 6-digit code on WhatsApp")).toBeVisible();
    await page.getByLabel("Code").fill("123456");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByText("That code is wrong or has expired")).toBeVisible();
    expect(await fakes.messages(phone)).toHaveLength(0);
  });

  test("a number without its country code is explained", async ({ page }) => {
    await page.goto("/login");
    await page.getByRole("tab", { name: "Phone (WhatsApp)" }).click();
    await page.getByLabel("Phone number").fill("12345");
    await page.getByRole("button", { name: "Send me a code on WhatsApp" }).click();
    await expect(page.getByText("with its country code").first()).toBeVisible();
  });

  test("a code stops working after 5 wrong tries", async ({ page, account, newPage, fakes, sql }) => {
    const acc = await account();
    expect(page).toBeTruthy();
    const phone = await withPhone(sql, acc.id);
    const p = await newPage();
    await p.goto("/login");
    await p.getByRole("tab", { name: "Phone (WhatsApp)" }).click();
    await p.getByLabel("Phone number").fill(phone);
    await p.getByRole("button", { name: "Send me a code on WhatsApp" }).click();
    const real = await fakes.waitForCode(phone);
    for (let i = 1; i <= 5; i++) {
      await p.getByLabel("Code").fill(String((Number(real) + i) % 1_000_000).padStart(6, "0"));
      await p.getByRole("button", { name: "Sign in" }).click();
      await expect(p.getByText("That code is wrong or has expired")).toBeVisible();
      await expect.poll(async () => (await sql`select attempts from phone_codes where phone = ${phone}`)[0].attempts).toBe(i);
    }
    await p.getByLabel("Code").fill(real);
    await p.getByRole("button", { name: "Sign in" }).click();
    await expect(p.getByText("That code is wrong or has expired")).toBeVisible();
    expect((await p.context().cookies()).some((c) => c.name === "le_session")).toBe(false);
  });

  test("when WhatsApp is down, people are told to use email", async ({ page, account, newPage, fakes, sql }) => {
    const acc = await account();
    expect(page).toBeTruthy();
    const phone = await withPhone(sql, acc.id);
    await fakes.fail({ service: "whatsapp", match: phone, status: 500 });
    const p = await newPage();
    await p.goto("/login");
    await p.getByRole("tab", { name: "Phone (WhatsApp)" }).click();
    await p.getByLabel("Phone number").fill(phone);
    await p.getByRole("button", { name: "Send me a code on WhatsApp" }).click();
    await expect(p.getByText("We couldn't send the code right now. Please try again in a moment, or use your email address.")).toBeVisible();
    await fakes.heal(phone);
  });
});
