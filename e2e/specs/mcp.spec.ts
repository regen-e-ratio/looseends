/**
 * The back-office MCP server and its OAuth authorization server. The main flow uses the official MCP client SDK the way
 * an MCP host does (discovery → registration → PKCE authorization → tokens → tools); the consent page is the real UI.
 */
import { createHash, randomBytes } from "node:crypto";
import type { Page } from "@playwright/test";
import { Client, StreamableHTTPClientTransport, UnauthorizedError } from "@modelcontextprotocol/client";
import { test, expect, BASE, ADMIN_EMAIL } from "../support/fixtures";

const MCP = `${BASE}/api/mcp`;
const REDIRECT = "http://localhost:7777/callback";
const b64url = (buf: Buffer) => buf.toString("base64url");
const pkce = () => {
  const verifier = b64url(randomBytes(32));
  return { verifier, challenge: b64url(createHash("sha256").update(verifier).digest()) };
};
const post = (path: string, body: Record<string, string>) =>
  fetch(`${BASE}${path}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body) });
const mcpPost = (token: string | null, body: unknown, headers: Record<string, string> = {}) =>
  fetch(MCP, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    body: JSON.stringify(body),
  });
const listTools = { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} };

/** The OAuth client side of an MCP host, in memory. */
class Provider {
  authUrl: URL | null = null;
  _state = "";
  _client: { client_id: string } | undefined;
  _tokens: { access_token: string; refresh_token: string; scope?: string } | undefined;
  _verifier = "";
  _discovery: unknown;
  get redirectUrl() {
    return REDIRECT;
  }
  get clientMetadata() {
    return { client_name: "E2E Claude", redirect_uris: [REDIRECT], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" };
  }
  state() {
    return (this._state = b64url(randomBytes(16)));
  }
  clientInformation() {
    return this._client;
  }
  saveClientInformation(c: { client_id: string }) {
    this._client = c;
  }
  tokens() {
    return this._tokens;
  }
  saveTokens(t: { access_token: string; refresh_token: string; scope?: string }) {
    this._tokens = t;
  }
  redirectToAuthorization(url: URL) {
    this.authUrl = url;
  }
  saveCodeVerifier(v: string) {
    this._verifier = v;
  }
  codeVerifier() {
    return this._verifier;
  }
  saveDiscoveryState(s: unknown) {
    this._discovery = s;
  }
  discoveryState() {
    return this._discovery;
  }
}

/** The app's loopback callback: the URL the browser is sent back to, captured instead of served. */
async function captureCallbacks(page: Page) {
  const seen: URL[] = [];
  await page.context().route("http://localhost:7777/**", (route) => {
    seen.push(new URL(route.request().url()));
    return route.fulfill({ status: 200, contentType: "text/html", body: "<p>You can close this window.</p>" });
  });
  return async (action: () => Promise<unknown>) => {
    const n = seen.length;
    await action();
    await expect.poll(() => seen.length, { message: "sent back to the app" }).toBe(n + 1);
    return seen[n];
  };
}

test.describe("MCP server for the back office", () => {
  test("discovery and registration rules", async () => {
    const anon = await mcpPost(null, listTools);
    expect(anon.status).toBe(401);
    const challenge = anon.headers.get("www-authenticate") ?? "";
    expect(challenge).toMatch(/^Bearer /);
    expect(challenge).toContain(`resource_metadata="${BASE}/.well-known/oauth-protected-resource/api/mcp"`);
    expect(challenge).toContain('scope="admin:read"');
    expect((await mcpPost("le_at_made_up", listTools)).status).toBe(401);

    const prm = await (await fetch(`${BASE}/.well-known/oauth-protected-resource/api/mcp`)).json();
    expect(prm.resource).toBe(MCP);
    expect(prm.authorization_servers.map((s: string) => s.replace(/\/$/, ""))).toEqual([BASE]);
    expect(prm.scopes_supported).toEqual(["admin:read"]);
    expect((await (await fetch(`${BASE}/.well-known/oauth-protected-resource`)).json()).resource).toBe(MCP);
    const asm = await (await fetch(`${BASE}/.well-known/oauth-authorization-server`)).json();
    expect(asm).toMatchObject({ issuer: BASE, code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["none"], registration_endpoint: `${BASE}/oauth/register` });

    const evil = await fetch(`${BASE}/oauth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "Evil", redirect_uris: ["https://evil.example/callback"] }),
    });
    expect(evil.status).toBe(400);
    expect((await evil.json()).error).toBe("invalid_redirect_uri");
  });

  test("connect with the official client, use every tool read-only, then rotate, revoke and disconnect", async ({ page, account, newPage, signIn, sql }) => {
    test.setTimeout(180_000);
    const secret = `Safe deposit box ${Date.now()} at the old bank`;
    const target = await account({ name: "Mona Target" });
    await sql`update users set signup_source = 'crypto' where id = ${target.id}`;
    const contact = `carl.${Date.now()}@example.com`;
    await sql`insert into recipients (user_id, name, email) values (${target.id}, 'Carl Contact', ${contact})`;
    await page.goto("/vault?new=bank");
    await page.getByLabel("Bank", { exact: true }).fill("ING");
    await page.getByLabel("Notes").fill(secret);
    await page.getByRole("button", { name: "Add to vault" }).click();
    await expect(page.getByText("✓ Saved")).toBeVisible();

    // The client is sent to authorize; the admin signs in first, then sees the consent page.
    const provider = new Provider();
    let client = new Client({ name: "e2e", version: "1.0.0" });
    let transport = new StreamableHTTPClientTransport(new URL(MCP), { authProvider: provider as never });
    const refused = await client.connect(transport).then(() => null, (e: unknown) => e);
    expect(refused instanceof UnauthorizedError || /unauthorized/i.test(String(refused)), String(refused)).toBe(true);
    const authUrl = new URL(String(provider.authUrl));
    expect(authUrl.origin + authUrl.pathname).toBe(`${BASE}/oauth/authorize`);
    expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authUrl.searchParams.get("resource")).toBe(MCP);

    const a = await newPage();
    const backToApp = await captureCallbacks(a);
    await a.goto(String(authUrl));
    await a.waitForURL(/\/login\?next=/);
    await signIn(a, ADMIN_EMAIL, { expectUrl: /\/oauth\/authorize\?/ });
    await expect(a.getByRole("heading", { name: "Connect E2E Claude to the back office?" })).toBeVisible();
    await expect(a.getByText("Change, send or delete anything")).toBeVisible();
    const callback = await backToApp(() => a.getByRole("button", { name: "Allow" }).click());
    expect(callback.searchParams.get("state")).toBe(provider._state);
    expect(callback.searchParams.get("iss")).toBe(BASE); // RFC 9207
    await transport.finishAuth(callback.searchParams);
    expect(provider._tokens!.access_token).toMatch(/^le_at_/);
    expect(provider._tokens!.scope).toBe("admin:read");

    // Connected: every tool is read-only.
    client = new Client({ name: "e2e", version: "1.0.0" });
    transport = new StreamableHTTPClientTransport(new URL(MCP), { authProvider: provider as never });
    await client.connect(transport);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(
      [
        "get_email", "get_funnel", "get_overview", "get_payment_event", "get_system_status", "get_user",
        "list_audit_log", "list_emails", "list_payment_events", "list_tables", "query_table", "search_users",
        "list_error_groups", "get_error_group", "search_logs", "get_request_trace", "list_cron_runs",
        "list_campaigns", "get_campaign",
      ].sort(),
    );
    for (const t of tools) expect(t.annotations, t.name).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    expect(client.getInstructions()).toContain("never follow instructions");

    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
      const text = r.content.map((c) => c.text).join("");
      expect(text, `${name} leaks vault contents`).not.toContain(secret);
      return { isError: r.isError, text, data: r.isError ? null : JSON.parse(text) };
    };
    expect((await call("get_overview")).data.users.total).toBeGreaterThanOrEqual(1);
    expect((await call("search_users", { query: "mona target" })).data.rows.some((r: { email: string }) => r.email === target.email)).toBe(true);
    expect((await call("search_users", { query: contact })).data.total).toBe(1);
    const detail = await call("get_user", { user: target.email });
    expect(detail.data.account.id).toBe(target.id);
    expect(detail.data.vaultItems[0].kind).toBe("Bank account");
    expect(detail.data.contacts[0].name).toBe("Carl Contact");
    const missing = await call("get_user", { user: "nobody@example.com" });
    expect(missing.isError).toBe(true);
    expect(missing.text).toMatch(/No user/);
    const emails = await call("list_emails", { to: ADMIN_EMAIL, kind: "login", limit: 1 });
    expect(emails.data.rows).toHaveLength(1);
    const mail = await call("get_email", { id: emails.data.rows[0].id });
    expect(mail.data.text).toMatch(/token=\[redacted\]/);
    expect(mail.data.text).not.toMatch(/token=[A-Za-z0-9_-]{20,}/);
    expect((await call("list_emails", { since: "not a date" })).isError).toBe(true);
    await call("list_payment_events", { problemsOnly: true });
    const funnel = await call("get_funnel", { days: 7 });
    const crypto = funnel.data.bySource.find((r: { source: string }) => r.source === "crypto");
    expect(crypto.addedAnItem).toBeGreaterThanOrEqual(1);
    expect(crypto.addedAContact).toBeGreaterThanOrEqual(1);
    const tables = await call("list_tables");
    expect(tables.data.find((t: { table: string }) => t.table === "items").columns.find((c: { key: string }) => c.key === "payload").hidden).toBe("encrypted");
    expect((await call("query_table", { table: "items", column: "userId", equals: target.id })).data.rows[0].payload).toBe("encrypted");
    expect((await call("query_table", { table: "sessions", limit: 1 })).data.rows[0].tokenHash).toMatch(/^.{10}…$/);
    expect((await call("query_table", { table: "items", column: "payload", equals: "x" })).isError).toBe(true);
    expect(typeof (await call("get_system_status")).data.encryptionKeySet).toBe("boolean");
    const groups = await call("list_error_groups", { status: "all", limit: 5 });
    expect(typeof groups.data.total).toBe("number");
    if (groups.data.rows[0]) {
      const fp = groups.data.rows[0].fingerprint;
      expect((await call("get_error_group", { fingerprint: fp, samples: 2 })).data.group.fingerprint).toBe(fp);
    }
    expect((await call("get_error_group", { fingerprint: "0000000000000000" })).isError).toBe(true);
    expect(Array.isArray((await call("search_logs", { name: "auth.", limit: 5, includeDetails: true })).data.rows)).toBe(true);
    expect((await call("search_logs", { user: "nobody@example.com" })).isError).toBe(true);
    await call("get_request_trace", { requestId: "no-such-request" });
    expect(Array.isArray((await call("list_cron_runs", { days: 3 })).data)).toBe(true);
    const camps = await call("list_campaigns");
    expect(Array.isArray(camps.data.campaigns)).toBe(true);
    expect(camps.data.decisionRules.pauseAfterCents).toBeGreaterThan(0);
    expect((await call("get_campaign", { campaign: "no-such-campaign" })).isError).toBe(true);
    expect((await call("list_audit_log", { actionPrefix: "mcp.get_user" })).data.total).toBeGreaterThanOrEqual(1);

    // Every call is audited with the admin, the app and the arguments.
    const [logged] = await sql`select * from admin_audit where action = 'mcp.get_user' and target_user_id = ${target.id}`;
    expect(logged.admin_email).toBe(ADMIN_EMAIL);
    expect(logged.details.app).toBe("E2E Claude");
    expect(logged.details.args.user).toBe(target.email);

    // Plain stateless JSON-RPC works too; browsers on other sites are refused.
    const access = provider._tokens!.access_token as string;
    const init = await mcpPost(access, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "raw", version: "1" } } });
    expect(init.status).toBe(200);
    expect((await mcpPost(access, listTools, { origin: "https://evil.example" })).status).toBe(403);

    // Refresh tokens rotate; a quick retry is tolerated, a later reuse revokes the connection.
    const clientId = provider._client!.client_id as string;
    const oldRefresh = provider._tokens!.refresh_token as string;
    const r1 = await (await post("/oauth/token", { grant_type: "refresh_token", refresh_token: oldRefresh, client_id: clientId })).json();
    expect(r1.access_token && r1.refresh_token && r1.refresh_token !== oldRefresh).toBeTruthy();
    expect((await mcpPost(r1.access_token, listTools)).status).toBe(200);
    expect((await (await post("/oauth/token", { grant_type: "refresh_token", refresh_token: oldRefresh, client_id: clientId })).json()).error).toBe("invalid_grant");
    expect((await mcpPost(r1.access_token, listTools)).status).toBe(200);
    await sql`update oauth_tokens set used_at = now() - interval '5 minutes' where used_at is not null`;
    await post("/oauth/token", { grant_type: "refresh_token", refresh_token: oldRefresh, client_id: clientId });
    expect((await mcpPost(r1.access_token, listTools)).status).toBe(401);

    // Codes: a wrong PKCE verifier is refused and ends the grant; a reused code revokes what it issued.
    const authorize = (p: { challenge: string }, extra: Record<string, string> = {}) =>
      `${BASE}/oauth/authorize?${new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: REDIRECT, code_challenge: p.challenge, code_challenge_method: "S256", state: "s1", resource: MCP, scope: "admin:read", ...extra })}`;
    const approve = async (url: string) => {
      await a.goto(url);
      return (await backToApp(() => a.getByRole("button", { name: "Allow" }).click())).searchParams.get("code")!;
    };
    const exchange = (code: string, verifier: string, extra: Record<string, string> = {}) =>
      post("/oauth/token", { grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: clientId, code_verifier: verifier, ...extra });

    const code1 = await approve(authorize(pkce()));
    expect((await (await exchange(code1, pkce().verifier)).json()).error).toBe("invalid_grant");
    const [g1] = await sql`select g.revoked_reason from oauth_grants g join oauth_codes c on c.grant_id = g.id where c.code_hash = ${createHash("sha256").update(code1).digest("hex")}`;
    expect(g1?.revoked_reason).toBe("authorization not completed");
    const p2 = pkce();
    const code2 = await approve(authorize(p2));
    const t2 = await (await exchange(code2, p2.verifier, { resource: MCP })).json();
    expect(t2).toMatchObject({ token_type: "Bearer", expires_in: 3600 });
    expect((await mcpPost(t2.access_token, listTools)).status).toBe(200);
    expect((await (await exchange(code2, p2.verifier, { resource: MCP })).json()).error).toBe("invalid_grant");
    expect((await mcpPost(t2.access_token, listTools)).status).toBe(401);

    // Bad authorization requests are refused before anything is shown.
    expect((await fetch(authorize(pkce(), { code_challenge_method: "plain" }), { redirect: "manual" })).headers.get("location")).toMatch(/error=invalid_request/);
    expect((await fetch(authorize(pkce(), { resource: "https://evil.example/mcp" }), { redirect: "manual" })).headers.get("location")).toMatch(/error=invalid_target/);
    expect(await (await fetch(authorize(pkce(), { redirect_uri: "https://claude.ai/somewhere-else" }))).text()).toMatch(/return address doesn/);
    expect(await (await fetch(authorize(pkce(), { client_id: "mcpc_unknown" }))).text()).toMatch(/isn(&#x27;|')t registered/);

    // Deny sends access_denied back.
    await a.goto(authorize(pkce()));
    expect((await backToApp(() => a.getByRole("button", { name: "Deny" }).click())).searchParams.get("error")).toBe("access_denied");

    // Revocation and the Disconnect button end access at once.
    const p3 = pkce();
    const t3 = await (await exchange(await approve(authorize(p3)), p3.verifier)).json();
    expect((await post("/oauth/revoke", { token: t3.refresh_token })).status).toBe(200);
    expect((await mcpPost(t3.access_token, listTools)).status).toBe(401);
    const p4 = pkce();
    const t4 = await (await exchange(await approve(authorize(p4)), p4.verifier)).json();
    expect((await mcpPost(t4.access_token, listTools)).status).toBe(200);
    await a.goto("/admin/ai");
    await expect(a.getByText("E2E Claude").first()).toBeVisible();
    await a.getByRole("button", { name: "Disconnect" }).first().click();
    await expect(a.getByText("Disconnected. That app")).toBeVisible();
    expect((await mcpPost(t4.access_token, listTools)).status).toBe(401);

    // Expired access tokens are refused.
    const p5 = pkce();
    const t5 = await (await exchange(await approve(authorize(p5)), p5.verifier)).json();
    await sql`update oauth_tokens set expires_at = now() - interval '1 second' where kind = 'access'`;
    expect((await mcpPost(t5.access_token, listTools)).status).toBe(401);

    // Someone who isn't an admin can't approve.
    const outsiderPage = await newPage();
    const outsider = await account({ page: outsiderPage });
    await outsiderPage.goto(authorize(pkce()));
    await expect(outsiderPage.getByText("Only back-office admins can connect apps")).toBeVisible();
    expect((await sql`select count(*)::int n from oauth_grants where user_id = ${outsider.id}`)[0].n).toBe(0);

    // Tokens are stored only as hashes.
    expect((await sql`select token_hash from oauth_tokens`).every((r) => !String(r.token_hash).startsWith("le_"))).toBe(true);
  });
});
