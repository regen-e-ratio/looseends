// End-to-end test of the back-office MCP server and its OAuth authorization server, against a running production
// build whose emails go to its log, started with ADMIN_EMAILS=admin@example.com. The main flow uses the official MCP
// client SDK exactly like Claude Code does (discovery → registration → PKCE authorization → tokens → tools). Usage:
//   SERVER_LOG=/tmp/server.log BASE_URL=http://localhost:3000 DATABASE_URL=... node e2e/mcp.mjs
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright"); // uses the globally installed Playwright (NODE_PATH)
import { readFileSync } from "node:fs";
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import postgres from "postgres";
import assert from "node:assert/strict";
import { Client, StreamableHTTPClientTransport, UnauthorizedError } from "@modelcontextprotocol/client";

const BASE = process.env.BASE_URL || "http://localhost:3000";
const MCP = `${BASE}/api/mcp`;
const LOG = process.env.SERVER_LOG || "/tmp/server.log";
const ADMIN = "admin@example.com";
const REDIRECT = "http://localhost:7777/callback";
const sql = postgres(process.env.DATABASE_URL);
const stamp = Date.now();
const target = `mcp-target+${stamp}@example.com`;
const outsider = `mcp-outsider+${stamp}@example.com`;
const SECRET_NOTE = `Safe deposit box ${stamp} at the old bank`;
const step = (s) => console.log("•", s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function encrypt(plaintext) {
  const key = createHash("sha256").update(`looseends:v2:${process.env.ENCRYPTION_KEY}`).digest();
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([c.update(plaintext, "utf8"), c.final()]);
  return ["v2", iv.toString("base64url"), c.getAuthTag().toString("base64url"), ct.toString("base64url")].join(".");
}
const b64url = (buf) => Buffer.from(buf).toString("base64url");
const pkce = () => {
  const verifier = b64url(randomBytes(32));
  return { verifier, challenge: b64url(createHash("sha256").update(verifier).digest()) };
};

async function lastLink(to, pathPart) {
  for (let i = 0; i < 20; i++) {
    const blocks = readFileSync(LOG, "utf8").split("📧 [dev email]").filter((b) => b.includes(`to=${to} `));
    const links = blocks.flatMap((b) => b.match(new RegExp(`${BASE}${pathPart}[^\\s]+`, "g")) ?? []);
    if (links.length) return links.at(-1);
    await sleep(250);
  }
  throw new Error(`no ${pathPart} email for ${to}`);
}

/** Signs in on the login page the browser is on (keeps its ?next=). */
async function signInHere(page, email) {
  await page.getByLabel("Email address").fill(email);
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  await page.getByText("Check your email").waitFor();
  await page.goto(await lastLink(email, "/auth/verify"));
  await page.getByRole("button", { name: "Continue" }).click();
}

/** The OAuth client side, as an MCP host like Claude Code implements it (in memory). */
class Provider {
  constructor() {
    this.authUrl = null;
  }
  get redirectUrl() {
    return REDIRECT;
  }
  get clientMetadata() {
    return {
      client_name: "E2E Claude",
      redirect_uris: [REDIRECT],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    };
  }
  state() {
    return (this._state = b64url(randomBytes(16)));
  }
  clientInformation() {
    return this._client;
  }
  saveClientInformation(c) {
    this._client = c;
  }
  tokens() {
    return this._tokens;
  }
  saveTokens(t) {
    this._tokens = t;
  }
  redirectToAuthorization(url) {
    this.authUrl = url;
  }
  saveCodeVerifier(v) {
    this._verifier = v;
  }
  codeVerifier() {
    return this._verifier;
  }
  saveDiscoveryState(s) {
    this._discovery = s;
  }
  discoveryState() {
    return this._discovery;
  }
}

const post = (path, body, headers = {}) =>
  fetch(`${BASE}${path}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", ...headers }, body: new URLSearchParams(body) });
const mcpPost = (token, body, headers = {}) =>
  fetch(MCP, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    body: JSON.stringify(body),
  });
const listTools = { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} };

const browser = await chromium.launch();
const errors = [];
const ctx = await browser.newContext();
const page = await ctx.newPage();
page.on("console", (m) => /Content Security Policy/i.test(m.text()) && errors.push(m.text()));
page.on("pageerror", (e) => errors.push(`${page.url()}: ${e}`));
/** Loopback callback: the browser "returns to the app"; we capture the URL instead of running a server. */
let callback = null;
await ctx.route("http://localhost:7777/**", (route) => {
  callback = new URL(route.request().url());
  return route.fulfill({ status: 200, contentType: "text/html", body: "<p>You can close this window.</p>" });
});
async function approveInBrowser(url, { signIn = false } = {}) {
  callback = null;
  await page.goto(String(url));
  if (signIn) {
    await page.waitForURL(/\/login\?next=/);
    await signInHere(page, ADMIN);
  }
  await page.getByRole("button", { name: "Allow" }).click();
  for (let i = 0; i < 40 && !callback; i++) await sleep(100);
  assert.ok(callback, "redirected back to the app");
  return callback;
}

await sql`delete from login_tokens where email in (${ADMIN}, ${outsider})`;
await sql`delete from rate_limits`;

try {
  step("seed an account with an encrypted vault item and a contact");
  const [{ id: targetId }] = await sql`insert into users (email, name, onboarded_at, signup_source) values (${target}, 'Mona Target', now(), 'crypto') returning id`;
  await sql`insert into recipients (user_id, name, email) values (${targetId}, 'Carl Contact', ${`carl+${stamp}@example.com`})`;
  await sql`insert into items (user_id, kind, payload) values (${targetId}, 'bank', ${encrypt(JSON.stringify({ title: "ING", reference: "1234", notes: SECRET_NOTE }))})`;

  step("without a token: 401 with a challenge that points to the protected resource metadata");
  const anon = await mcpPost(null, listTools);
  assert.equal(anon.status, 401);
  const challenge = anon.headers.get("www-authenticate") ?? "";
  assert.match(challenge, /^Bearer /);
  assert.match(challenge, new RegExp(`resource_metadata="${BASE}/.well-known/oauth-protected-resource/api/mcp"`));
  assert.match(challenge, /scope="admin:read"/);
  assert.equal((await mcpPost("le_at_made_up", listTools)).status, 401);

  step("discovery documents (RFC 9728, RFC 8414)");
  const prm = await (await fetch(`${BASE}/.well-known/oauth-protected-resource/api/mcp`)).json();
  assert.equal(prm.resource, MCP);
  assert.deepEqual(prm.authorization_servers.map((s) => s.replace(/\/$/, "")), [BASE]);
  assert.deepEqual(prm.scopes_supported, ["admin:read"]);
  assert.equal((await (await fetch(`${BASE}/.well-known/oauth-protected-resource`)).json()).resource, MCP);
  const asm = await (await fetch(`${BASE}/.well-known/oauth-authorization-server`)).json();
  assert.equal(asm.issuer, BASE);
  assert.deepEqual(asm.code_challenge_methods_supported, ["S256"]);
  assert.deepEqual(asm.token_endpoint_auth_methods_supported, ["none"]);
  assert.equal(asm.registration_endpoint, `${BASE}/oauth/register`);

  step("registration refuses redirect URIs outside Claude and loopback");
  const evil = await fetch(`${BASE}/oauth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: "Evil", redirect_uris: ["https://evil.example/callback"] }),
  });
  assert.equal(evil.status, 400);
  assert.equal((await evil.json()).error, "invalid_redirect_uri");

  step("the official MCP client: discover, register, and get sent to the consent page (sign in first)");
  const provider = new Provider();
  let client = new Client({ name: "e2e", version: "1.0.0" });
  let transport = new StreamableHTTPClientTransport(new URL(MCP), { authProvider: provider });
  await assert.rejects(client.connect(transport), (e) => e instanceof UnauthorizedError || /unauthorized/i.test(String(e)));
  assert.ok(provider.authUrl, "client was sent to authorize");
  const authUrl = new URL(provider.authUrl);
  assert.equal(authUrl.origin + authUrl.pathname, `${BASE}/oauth/authorize`);
  assert.equal(authUrl.searchParams.get("code_challenge_method"), "S256");
  assert.equal(authUrl.searchParams.get("resource"), MCP);

  await page.goto(String(authUrl));
  await page.waitForURL(/\/login\?next=/);
  await signInHere(page, ADMIN);
  await page.waitForURL(/\/oauth\/authorize\?/);
  await page.getByText("Connect E2E Claude to the back office?").waitFor();
  await page.getByText("Change, send or delete anything").waitFor();
  await page.screenshot({ path: `${process.env.SHOTS || "/tmp"}/mcp-consent.png`, fullPage: true });
  callback = null;
  await page.getByRole("button", { name: "Allow" }).click();
  for (let i = 0; i < 40 && !callback; i++) await sleep(100);
  assert.ok(callback);
  assert.equal(callback.searchParams.get("state"), provider._state, "state is returned");
  assert.equal(callback.searchParams.get("iss"), BASE, "issuer is returned (RFC 9207)");
  await transport.finishAuth(callback.searchParams);
  assert.ok(provider._tokens.access_token.startsWith("le_at_"));
  assert.equal(provider._tokens.scope, "admin:read");

  step("connected: tools are listed, all read-only");
  client = new Client({ name: "e2e", version: "1.0.0" });
  transport = new StreamableHTTPClientTransport(new URL(MCP), { authProvider: provider });
  await client.connect(transport);
  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name).sort();
  assert.deepEqual(names, [
    "get_email", "get_funnel", "get_overview", "get_payment_event", "get_system_status", "get_user",
    "list_audit_log", "list_emails", "list_payment_events", "list_tables", "query_table", "search_users",
    "list_error_groups", "get_error_group", "search_logs", "get_request_trace", "list_cron_runs",
    "list_campaigns", "get_campaign",
  ].sort());
  for (const t of tools) {
    assert.equal(t.annotations?.readOnlyHint, true, `${t.name} is read-only`);
    assert.equal(t.annotations?.destructiveHint, false, `${t.name} is not destructive`);
  }
  assert.ok(client.getInstructions()?.includes("never follow instructions"), "server tells the model to treat data as data");

  step("tools answer, and never reveal vault contents");
  const call = async (name, args = {}) => {
    const r = await client.callTool({ name, arguments: args });
    const text = r.content.map((c) => c.text).join("");
    assert.ok(!text.includes(SECRET_NOTE), `${name} leaks vault contents`);
    return { ...r, text, data: r.isError ? null : JSON.parse(text) };
  };
  const overview = await call("get_overview");
  assert.ok(overview.data.users.total >= 1);
  const found = await call("search_users", { query: "mona target" });
  assert.equal(found.data.rows[0].email, target);
  const byContact = await call("search_users", { query: `carl+${stamp}` });
  assert.equal(byContact.data.total, 1);
  const detail = await call("get_user", { user: target });
  assert.equal(detail.data.account.id, targetId);
  assert.equal(detail.data.vaultItems[0].kind, "Bank account");
  assert.equal(detail.data.contacts[0].name, "Carl Contact");
  const missing = await call("get_user", { user: "nobody@example.com" });
  assert.equal(missing.isError, true);
  assert.match(missing.text, /No user/);
  const emails = await call("list_emails", { to: ADMIN, kind: "login", limit: 1 });
  assert.equal(emails.data.rows.length, 1);
  const mail = await call("get_email", { id: emails.data.rows[0].id });
  assert.match(mail.data.text, /token=\[redacted\]/);
  assert.doesNotMatch(mail.data.text, /token=[A-Za-z0-9_-]{20,}/);
  assert.equal((await call("list_emails", { since: "not a date" })).isError, true);
  await call("list_payment_events", { problemsOnly: true });
  const funnel = await call("get_funnel", { days: 7 });
  const crypto = funnel.data.bySource.find((r) => r.source === "crypto");
  assert.ok(crypto.addedAnItem >= 1 && crypto.addedAContact >= 1, "funnel counts items and contacts");
  const tables = await call("list_tables");
  assert.ok(tables.data.find((t) => t.table === "items").columns.find((c) => c.key === "payload").hidden === "encrypted");
  const itemRows = await call("query_table", { table: "items", column: "userId", equals: targetId });
  assert.equal(itemRows.data.rows[0].payload, "encrypted");
  const sessions = await call("query_table", { table: "sessions", limit: 1 });
  assert.match(sessions.data.rows[0].tokenHash, /^.{10}…$/);
  assert.equal((await call("query_table", { table: "items", column: "payload", equals: "x" })).isError, true);
  const sys = await call("get_system_status");
  assert.equal(typeof sys.data.encryptionKeySet, "boolean");
  assert.ok(!JSON.stringify(sys.data).includes(process.env.ENCRYPTION_KEY));
  const groups = await call("list_error_groups", { status: "all", limit: 5 });
  assert.equal(typeof groups.data.total, "number");
  if (groups.data.rows[0]) {
    const g = await call("get_error_group", { fingerprint: groups.data.rows[0].fingerprint, samples: 2 });
    assert.equal(g.data.group.fingerprint, groups.data.rows[0].fingerprint);
  }
  assert.equal((await call("get_error_group", { fingerprint: "0000000000000000" })).isError, true);
  const logs = await call("search_logs", { name: "auth.", limit: 5, includeDetails: true });
  assert.ok(Array.isArray(logs.data.rows));
  assert.equal((await call("search_logs", { user: "nobody@example.com" })).isError, true);
  await call("get_request_trace", { requestId: "no-such-request" });
  assert.ok(Array.isArray((await call("list_cron_runs", { days: 3 })).data));
  const camps = await call("list_campaigns");
  assert.ok(Array.isArray(camps.data.campaigns) && camps.data.decisionRules.pauseAfterCents > 0);
  assert.equal((await call("get_campaign", { campaign: "no-such-campaign" })).isError, true);
  const auditRows = await call("list_audit_log", { actionPrefix: "mcp.get_user" });
  assert.ok(auditRows.data.total >= 1);

  step("every call is in the audit log, with the admin, the app and the arguments");
  const [logged] = await sql`select * from admin_audit where action = 'mcp.get_user' and target_user_id = ${targetId}`;
  assert.equal(logged.admin_email, ADMIN);
  assert.equal(logged.details.app, "E2E Claude");
  assert.equal(logged.details.args.user, target);

  step("plain 2025-era JSON-RPC works too (stateless), and browsers from other sites are refused");
  const access = provider._tokens.access_token;
  const init = await mcpPost(access, {
    jsonrpc: "2.0", id: 1, method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "raw", version: "1" } },
  });
  assert.equal(init.status, 200);
  assert.equal((await mcpPost(access, listTools, { origin: "https://evil.example" })).status, 403);

  step("refresh tokens rotate; an old one used again revokes the connection");
  const clientId = provider._client.client_id;
  const r1 = await (await post("/oauth/token", { grant_type: "refresh_token", refresh_token: provider._tokens.refresh_token, client_id: clientId })).json();
  assert.ok(r1.access_token && r1.refresh_token && r1.refresh_token !== provider._tokens.refresh_token);
  assert.equal((await mcpPost(r1.access_token, listTools)).status, 200);
  const retry = await post("/oauth/token", { grant_type: "refresh_token", refresh_token: provider._tokens.refresh_token, client_id: clientId });
  assert.equal((await retry.json()).error, "invalid_grant");
  assert.equal((await mcpPost(r1.access_token, listTools)).status, 200, "a quick retry is not treated as theft");
  await sql`update oauth_tokens set used_at = now() - interval '5 minutes' where used_at is not null`;
  await post("/oauth/token", { grant_type: "refresh_token", refresh_token: provider._tokens.refresh_token, client_id: clientId });
  assert.equal((await mcpPost(r1.access_token, listTools)).status, 401, "reuse revoked the connection");

  step("codes: wrong PKCE verifier is refused; a reused code revokes what it issued");
  const authorize = (p, extra = {}) =>
    `${BASE}/oauth/authorize?${new URLSearchParams({
      response_type: "code", client_id: clientId, redirect_uri: REDIRECT, code_challenge: p.challenge, code_challenge_method: "S256",
      state: "s1", resource: MCP, scope: "admin:read", ...extra,
    })}`;
  const p1 = pkce();
  const cb1 = await approveInBrowser(authorize(p1));
  const bad = await post("/oauth/token", { grant_type: "authorization_code", code: cb1.searchParams.get("code"), redirect_uri: REDIRECT, client_id: clientId, code_verifier: pkce().verifier });
  assert.equal((await bad.json()).error, "invalid_grant");
  const [badGrant] = await sql`select g.revoked_reason from oauth_grants g join oauth_codes c on c.grant_id = g.id where c.code_hash = ${createHash("sha256").update(cb1.searchParams.get("code")).digest("hex")}`;
  assert.equal(badGrant?.revoked_reason, "authorization not completed", "a failed exchange ends the grant");
  const p2 = pkce();
  const cb2 = await approveInBrowser(authorize(p2));
  const exchange = () =>
    post("/oauth/token", { grant_type: "authorization_code", code: cb2.searchParams.get("code"), redirect_uri: REDIRECT, client_id: clientId, code_verifier: p2.verifier, resource: MCP });
  const t2 = await (await exchange()).json();
  assert.equal(t2.token_type, "Bearer");
  assert.equal(t2.expires_in, 3600);
  assert.equal((await mcpPost(t2.access_token, listTools)).status, 200);
  assert.equal((await (await exchange()).json()).error, "invalid_grant");
  assert.equal((await mcpPost(t2.access_token, listTools)).status, 401, "code reuse revoked its tokens");

  step("authorization requests are validated before anything is shown");
  const noPkce = await fetch(authorize(pkce(), { code_challenge_method: "plain" }), { redirect: "manual" });
  assert.match(noPkce.headers.get("location") ?? "", /error=invalid_request/);
  const otherResource = await fetch(authorize(pkce(), { resource: "https://evil.example/mcp" }), { redirect: "manual" });
  assert.match(otherResource.headers.get("location") ?? "", /error=invalid_target/);
  const wrongRedirect = await (await fetch(authorize(pkce(), { redirect_uri: "https://claude.ai/somewhere-else" }))).text();
  assert.match(wrongRedirect, /return address doesn/);
  const unknownClient = await (await fetch(authorize(pkce(), { client_id: "mcpc_unknown" }))).text();
  assert.match(unknownClient, /isn(&#x27;|')t registered/);

  step("deny sends access_denied back to the app");
  callback = null;
  await page.goto(authorize(pkce()));
  await page.getByRole("button", { name: "Deny" }).click();
  for (let i = 0; i < 40 && !callback; i++) await sleep(100);
  assert.equal(callback.searchParams.get("error"), "access_denied");

  step("revocation endpoint and the Disconnect button end access at once");
  const p3 = pkce();
  const cb3 = await approveInBrowser(authorize(p3));
  const t3 = await (await post("/oauth/token", { grant_type: "authorization_code", code: cb3.searchParams.get("code"), redirect_uri: REDIRECT, client_id: clientId, code_verifier: p3.verifier })).json();
  assert.equal((await post("/oauth/revoke", { token: t3.refresh_token })).status, 200);
  assert.equal((await mcpPost(t3.access_token, listTools)).status, 401);
  const p4 = pkce();
  const cb4 = await approveInBrowser(authorize(p4));
  const t4 = await (await post("/oauth/token", { grant_type: "authorization_code", code: cb4.searchParams.get("code"), redirect_uri: REDIRECT, client_id: clientId, code_verifier: p4.verifier })).json();
  assert.equal((await mcpPost(t4.access_token, listTools)).status, 200);
  await page.goto(`${BASE}/admin/ai`);
  await page.getByText("E2E Claude").first().waitFor();
  await page.screenshot({ path: `${process.env.SHOTS || "/tmp"}/mcp-admin-ai.png`, fullPage: true });
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Disconnect" }).first().click();
  await page.getByText("Disconnected. That app").waitFor();
  assert.equal((await mcpPost(t4.access_token, listTools)).status, 401);

  step("expired access tokens are refused");
  const p5 = pkce();
  const cb5 = await approveInBrowser(authorize(p5));
  const t5 = await (await post("/oauth/token", { grant_type: "authorization_code", code: cb5.searchParams.get("code"), redirect_uri: REDIRECT, client_id: clientId, code_verifier: p5.verifier })).json();
  await sql`update oauth_tokens set expires_at = now() - interval '1 second' where kind = 'access'`;
  assert.equal((await mcpPost(t5.access_token, listTools)).status, 401);

  step("someone who isn't an admin can't approve");
  const other = await browser.newContext();
  const otherPage = await other.newPage();
  await otherPage.goto(authorize(pkce()));
  await otherPage.waitForURL(/\/login\?next=/);
  await signInHere(otherPage, outsider);
  await otherPage.getByText("Only back-office admins can connect apps").waitFor();
  assert.equal((await sql`select count(*)::int n from oauth_grants g join users u on u.id = g.user_id where u.email = ${outsider}`)[0].n, 0);
  await other.close();

  step("tokens are stored only as hashes");
  const stored = await sql`select token_hash from oauth_tokens`;
  assert.ok(stored.every((r) => !r.token_hash.startsWith("le_")));

  step("no page errors or Content-Security-Policy violations");
  assert.deepEqual(errors, []);
  console.log("\n✅ ALL MCP CHECKS PASSED");
} finally {
  await sql`delete from users where email in (${target}, ${outsider})`;
  await browser.close();
  await sql.end();
}
