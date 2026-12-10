import "server-only";
import { log } from "./log";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import { OAuthError, OAuthErrorCode, type AuthInfo } from "@modelcontextprotocol/server";
import { db, schema } from "@/db";
import type { OAuthClient, OAuthGrant, User } from "@/db/schema";
import { appUrl } from "./config";
import { hashToken } from "./crypto";
import { isAdmin } from "./admin";

/**
 * OAuth 2.1 authorization server for the back-office MCP server (/api/mcp). The app is both the authorization
 * server and the resource server. What it implements, and why:
 *
 * - Discovery: protected resource metadata (RFC 9728) and authorization server metadata (RFC 8414).
 * - Clients are public (no secrets): registered on the fly (RFC 7591) or identified by a client metadata document
 *   URL. Redirect URIs must be on a trusted host (Claude's sites, or loopback for Claude Code), so a link sent to
 *   an admin can never hand a code to someone else.
 * - Authorization code flow with PKCE S256 only; codes are single-use and expire after 5 minutes. A reused code
 *   revokes everything issued from it.
 * - Tokens are opaque random strings; only their SHA-256 hash is stored. Access tokens last 1 hour and are bound to
 *   this MCP endpoint (RFC 8707 resource). Refresh tokens rotate on every use; reusing an old one revokes the grant.
 * - Only back-office admins (ADMIN_EMAILS) can grant access, after signing in and confirming on a consent page.
 *   Every token is re-checked against ADMIN_EMAILS on each request, so removing an admin cuts their connections.
 */

export const SCOPES = {
  "admin:read": "Read the back office: users, subscriptions, release switches, emails, payments, audit log",
} as const;
export type Scope = keyof typeof SCOPES;
export const DEFAULT_SCOPE: Scope = "admin:read";

const ACCESS_TTL_S = 60 * 60;
const REFRESH_TTL_S = 30 * 24 * 60 * 60;
const CODE_TTL_S = 5 * 60;
/** A refresh token presented again within this window is treated as a client retry, not a theft. */
const REFRESH_RETRY_GRACE_MS = 60_000;

export const issuer = () => appUrl();
export const mcpResource = () => `${appUrl()}/api/mcp`;
export const protectedResourceMetadataUrl = () => `${appUrl()}/.well-known/oauth-protected-resource/api/mcp`;

export function authorizationServerMetadata() {
  const base = issuer();
  return {
    issuer: base,
    authorization_endpoint: `${base}/oauth/authorize`,
    token_endpoint: `${base}/oauth/token`,
    registration_endpoint: `${base}/oauth/register`,
    revocation_endpoint: `${base}/oauth/revoke`,
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    revocation_endpoint_auth_methods_supported: ["none"],
    scopes_supported: Object.keys(SCOPES),
    authorization_response_iss_parameter_supported: true,
    client_id_metadata_document_supported: true,
    service_documentation: `${base}/admin/ai`,
  };
}

// ---------- helpers ----------

const now = () => new Date();
const inSeconds = (s: number) => new Date(Date.now() + s * 1000);

export class OAuthProblem extends Error {
  constructor(
    readonly error: string,
    readonly description: string,
    readonly status = 400,
  ) {
    super(description);
  }
}

function newSecret(prefix: string): { value: string; hash: string } {
  const value = `${prefix}${randomBytes(32).toString("base64url")}`;
  return { value, hash: hashToken(value) };
}

/** Hosts whose https redirect URIs and client metadata documents are trusted. Loopback is always allowed. */
export function trustedHosts(): string[] {
  const extra = (process.env.MCP_TRUSTED_HOSTS ?? "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  return ["claude.ai", "claude.com", ...extra];
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** A redirect URI we may send codes to: https on a trusted host, or http(s) on loopback (native apps, RFC 8252). */
export function redirectUriAllowed(uri: string): boolean {
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return false;
  }
  if (u.hash || u.username || u.password || uri.length > 500) return false;
  if (LOOPBACK.has(u.hostname)) return u.protocol === "http:" || u.protocol === "https:";
  return u.protocol === "https:" && trustedHosts().includes(u.hostname);
}

/** Exact match, except that loopback redirect URIs may use any port (RFC 8252 §7.3). */
export function redirectUriMatches(registered: string[], uri: string): boolean {
  if (registered.includes(uri)) return true;
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return false;
  }
  if (!LOOPBACK.has(u.hostname)) return false;
  return registered.some((r) => {
    try {
      const v = new URL(r);
      return LOOPBACK.has(v.hostname) && v.protocol === u.protocol && v.hostname === u.hostname && v.pathname === u.pathname && v.search === u.search;
    } catch {
      return false;
    }
  });
}

function sameResource(a: string, b: string): boolean {
  const norm = (s: string) => s.replace(/#.*$/, "").replace(/\/$/, "");
  return norm(a) === norm(b);
}

/**
 * The scopes to grant for a request. Unknown scopes (e.g. offline_access, openid) are left out rather than refused,
 * as OAuth allows (RFC 6749 §3.3); the token response and the consent screen say what was actually granted.
 */
export function parseScope(raw: string | null | undefined): Scope[] {
  const known = [...new Set((raw ?? "").split(" ").filter((s): s is Scope => Object.hasOwn(SCOPES, s)))];
  return known.length ? known : [DEFAULT_SCOPE];
}

/** Where the login page may send someone after signing in: only the consent page and the back office. */
export function safeNextPath(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 2000 || v.includes("\\") || v.startsWith("//")) return null;
  if (v.startsWith("/oauth/authorize?") || v === "/admin" || v.startsWith("/admin/")) return v;
  // Confirming an address added to an account needs that account signed in.
  if (v.startsWith("/auth/confirm-email?token=") || v === "/settings") return v;
  return null;
}

// ---------- clients ----------

const clientMetadataSchema = (raw: unknown) => {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const redirectUris = Array.isArray(o.redirect_uris) ? o.redirect_uris.filter((u): u is string => typeof u === "string") : [];
  if (redirectUris.length === 0 || redirectUris.length > 10) throw new OAuthProblem("invalid_redirect_uri", "Between 1 and 10 redirect_uris are required.");
  const bad = redirectUris.find((u) => !redirectUriAllowed(u));
  if (bad) throw new OAuthProblem("invalid_redirect_uri", `Redirect URI not allowed: ${bad.slice(0, 200)}`);
  for (const [key, allowed] of [
    ["grant_types", ["authorization_code", "refresh_token"]],
    ["response_types", ["code"]],
  ] as const) {
    const v = o[key];
    if (v !== undefined && (!Array.isArray(v) || v.some((x) => !(allowed as readonly string[]).includes(x)))) {
      throw new OAuthProblem("invalid_client_metadata", `Unsupported ${key}.`);
    }
  }
  const name = typeof o.client_name === "string" && o.client_name.trim() ? o.client_name.trim().slice(0, 100) : "Unnamed app";
  const clientUri = typeof o.client_uri === "string" && /^https:\/\//.test(o.client_uri) ? o.client_uri.slice(0, 300) : null;
  return { redirectUris, name, clientUri };
};

/** Dynamic client registration (RFC 7591). Public clients only: the response always says `none`. */
export async function registerClient(body: unknown) {
  const meta = clientMetadataSchema(body);
  const id = `mcpc_${randomBytes(16).toString("base64url")}`;
  const [client] = await db
    .insert(schema.oauthClients)
    .values({ id, kind: "dcr", name: meta.name, redirectUris: meta.redirectUris, clientUri: meta.clientUri })
    .returning();
  return {
    client_id: client.id,
    client_id_issued_at: Math.floor(client.createdAt.getTime() / 1000),
    client_name: client.name,
    redirect_uris: client.redirectUris,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
    ...(client.clientUri ? { client_uri: client.clientUri } : {}),
  };
}

/**
 * A client by id. An https URL id is a client ID metadata document: fetched from a trusted host only (no
 * requests to arbitrary addresses), and cached for a day.
 */
export async function findClient(clientId: string): Promise<OAuthClient | null> {
  if (!clientId || clientId.length > 500) return null;
  const cached = await db.query.oauthClients.findFirst({ where: eq(schema.oauthClients.id, clientId) });
  if (!clientId.startsWith("https://")) return cached ?? null;
  if (cached?.fetchedAt && Date.now() - cached.fetchedAt.getTime() < 86_400_000) return cached;
  let url: URL;
  try {
    url = new URL(clientId);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || !trustedHosts().includes(url.hostname) || url.hash) return null;
  try {
    const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(5000), headers: { accept: "application/json" } });
    if (!res.ok) return cached ?? null;
    const text = await res.text();
    if (text.length > 20_000) return null;
    const doc = JSON.parse(text) as Record<string, unknown>;
    if (doc.client_id !== clientId) return null;
    const meta = clientMetadataSchema(doc);
    const values = { kind: "cimd" as const, name: meta.name, redirectUris: meta.redirectUris, clientUri: meta.clientUri, fetchedAt: now() };
    const [client] = await db
      .insert(schema.oauthClients)
      .values({ id: clientId, ...values })
      .onConflictDoUpdate({ target: schema.oauthClients.id, set: values })
      .returning();
    return client;
  } catch (err) {
    log({ level: "warn", source: "auth", name: "oauth.client_metadata_failed", error: err, details: { clientId } });
    return cached ?? null;
  }
}

// ---------- authorization ----------

export type AuthorizeRequest = {
  client: OAuthClient;
  redirectUri: string;
  state: string | null;
  codeChallenge: string;
  scopes: Scope[];
  resource: string;
};

export type AuthorizeCheck =
  /** Can't safely redirect back (unknown client or redirect URI): show the error on our page. */
  | { kind: "fatal"; message: string }
  /** Tell the client through its redirect URI. */
  | { kind: "redirect"; url: string }
  | { kind: "ok"; request: AuthorizeRequest };

/** The URL that sends the browser back to the client with `params` (plus state and iss, RFC 9207). */
export function clientRedirect(redirectUri: string, params: Record<string, string>, state: string | null): string {
  const url = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  if (state !== null) url.searchParams.set("state", state);
  url.searchParams.set("iss", issuer());
  return url.toString();
}

/** Validates an authorization request (the query string of /oauth/authorize). */
export async function checkAuthorizeRequest(p: URLSearchParams): Promise<AuthorizeCheck> {
  const client = await findClient(p.get("client_id") ?? "");
  if (!client) return { kind: "fatal", message: "This app isn't registered. Start the connection again from Claude." };
  const redirectUri = p.get("redirect_uri") ?? "";
  if (!redirectUri || !redirectUriMatches(client.redirectUris, redirectUri) || !redirectUriAllowed(redirectUri)) {
    return { kind: "fatal", message: "The app's return address doesn't match its registration." };
  }
  const state = p.get("state");
  const fail = (error: string, description: string): AuthorizeCheck => ({
    kind: "redirect",
    url: clientRedirect(redirectUri, { error, error_description: description }, state),
  });
  if (p.get("response_type") !== "code") return fail("unsupported_response_type", "Only response_type=code is supported.");
  const codeChallenge = p.get("code_challenge") ?? "";
  if (!/^[A-Za-z0-9_-]{43}$/.test(codeChallenge) || p.get("code_challenge_method") !== "S256") {
    return fail("invalid_request", "PKCE with code_challenge_method=S256 is required.");
  }
  const scopes = parseScope(p.get("scope"));
  const resource = p.get("resource") ?? mcpResource();
  if (!sameResource(resource, mcpResource())) return fail("invalid_target", "Unknown resource.");
  return { kind: "ok", request: { client, redirectUri, state, codeChallenge, scopes, resource: mcpResource() } };
}

/** The admin approved: records the grant and returns the URL that hands the client its code. */
export async function approve(user: User, req: AuthorizeRequest): Promise<{ url: string; grant: OAuthGrant }> {
  if (!isAdmin(user)) throw new OAuthProblem("access_denied", "Only back-office admins can connect apps.", 403);
  const [grant] = await db
    .insert(schema.oauthGrants)
    .values({ clientId: req.client.id, userId: user.id, scope: req.scopes.join(" "), resource: req.resource, redirectUri: req.redirectUri })
    .returning();
  const code = newSecret("le_code_");
  await db.insert(schema.oauthCodes).values({
    codeHash: code.hash,
    grantId: grant.id,
    redirectUri: req.redirectUri,
    codeChallenge: req.codeChallenge,
    expiresAt: inSeconds(CODE_TTL_S),
  });
  return { url: clientRedirect(req.redirectUri, { code: code.value }, req.state), grant };
}

// ---------- tokens ----------

export async function revokeGrant(grantId: string, reason: string): Promise<void> {
  // Reuse of a spent code or refresh token can mean a stolen token: worth an alert.
  if (/reused/.test(reason)) log({ level: "error", source: "auth", name: "oauth.token_reuse", message: `Connection revoked: ${reason}`, details: { grantId } });
  await db
    .update(schema.oauthGrants)
    .set({ revokedAt: now(), revokedReason: reason })
    .where(and(eq(schema.oauthGrants.id, grantId), isNull(schema.oauthGrants.revokedAt)));
  await db.delete(schema.oauthTokens).where(eq(schema.oauthTokens.grantId, grantId));
}

async function issueTokens(grant: OAuthGrant) {
  const access = newSecret("le_at_");
  const refresh = newSecret("le_rt_");
  await db.insert(schema.oauthTokens).values([
    { tokenHash: access.hash, grantId: grant.id, kind: "access", expiresAt: inSeconds(ACCESS_TTL_S) },
    { tokenHash: refresh.hash, grantId: grant.id, kind: "refresh", expiresAt: inSeconds(REFRESH_TTL_S) },
  ]);
  return {
    access_token: access.value,
    token_type: "Bearer",
    expires_in: ACCESS_TTL_S,
    refresh_token: refresh.value,
    scope: grant.scope,
  };
}

function pkceMatches(verifier: string, challenge: string): boolean {
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false;
  const computed = Buffer.from(createHash("sha256").update(verifier).digest("base64url"));
  const expected = Buffer.from(challenge);
  return computed.length === expected.length && timingSafeEqual(computed, expected);
}

/** The grant behind a code or refresh token, checked for revocation, the client and the admin. */
async function liveGrant(grantId: string, clientId: string) {
  const row = await db
    .select({ grant: schema.oauthGrants, user: schema.users })
    .from(schema.oauthGrants)
    .innerJoin(schema.users, eq(schema.users.id, schema.oauthGrants.userId))
    .where(eq(schema.oauthGrants.id, grantId))
    .limit(1)
    .then((r) => r[0]);
  if (!row || row.grant.revokedAt) throw new OAuthProblem("invalid_grant", "This connection was revoked.");
  if (row.grant.clientId !== clientId) throw new OAuthProblem("invalid_grant", "The grant belongs to another client.");
  if (!isAdmin(row.user)) {
    await revokeGrant(grantId, "no longer an admin");
    throw new OAuthProblem("invalid_grant", "This account can no longer use the back office.");
  }
  return row.grant;
}

/** The token endpoint: authorization_code and refresh_token grants. */
export async function tokenRequest(p: URLSearchParams) {
  const clientId = p.get("client_id") ?? "";
  if (!clientId) throw new OAuthProblem("invalid_client", "client_id is required.", 401);
  const resource = p.get("resource");
  if (resource && !sameResource(resource, mcpResource())) throw new OAuthProblem("invalid_target", "Unknown resource.");

  const grantType = p.get("grant_type");
  if (grantType === "authorization_code") {
    const codeHash = hashToken(p.get("code") ?? "");
    const code = await db.query.oauthCodes.findFirst({ where: eq(schema.oauthCodes.codeHash, codeHash) });
    if (!code) throw new OAuthProblem("invalid_grant", "Unknown authorization code.");
    // Single use: a second use means the code leaked, so everything issued from it is revoked (OAuth 2.1 §4.1.3).
    const [claimed] = await db
      .update(schema.oauthCodes)
      .set({ usedAt: now() })
      .where(and(eq(schema.oauthCodes.codeHash, codeHash), isNull(schema.oauthCodes.usedAt)))
      .returning();
    if (!claimed) {
      await revokeGrant(code.grantId, "authorization code reused");
      throw new OAuthProblem("invalid_grant", "Authorization code already used.");
    }
    // The code is spent either way; a failed exchange ends the grant it was for, so it never shows as connected.
    const failure =
      code.expiresAt < now()
        ? "Authorization code expired."
        : code.redirectUri !== p.get("redirect_uri")
          ? "redirect_uri doesn't match."
          : !pkceMatches(p.get("code_verifier") ?? "", code.codeChallenge)
            ? "PKCE verification failed."
            : null;
    if (failure) {
      await revokeGrant(code.grantId, "authorization not completed");
      throw new OAuthProblem("invalid_grant", failure);
    }
    const grant = await liveGrant(code.grantId, clientId);
    return issueTokens(grant);
  }

  if (grantType === "refresh_token") {
    const tokenHash = hashToken(p.get("refresh_token") ?? "");
    const token = await db.query.oauthTokens.findFirst({ where: and(eq(schema.oauthTokens.tokenHash, tokenHash), eq(schema.oauthTokens.kind, "refresh")) });
    if (!token) throw new OAuthProblem("invalid_grant", "Unknown refresh token.");
    const [claimed] = await db
      .update(schema.oauthTokens)
      .set({ usedAt: now() })
      .where(and(eq(schema.oauthTokens.tokenHash, tokenHash), isNull(schema.oauthTokens.usedAt)))
      .returning();
    if (!claimed) {
      // Rotation: an old refresh token coming back means two parties hold it. Revoke the grant, unless this looks
      // like the client retrying a request whose answer it lost.
      if (token.usedAt && Date.now() - token.usedAt.getTime() > REFRESH_RETRY_GRACE_MS) await revokeGrant(token.grantId, "refresh token reused");
      throw new OAuthProblem("invalid_grant", "Refresh token already used.");
    }
    if (token.expiresAt < now()) throw new OAuthProblem("invalid_grant", "Refresh token expired.");
    const grant = await liveGrant(token.grantId, clientId);
    // A refresh can narrow the scope but never widen it.
    if (parseScope(p.get("scope") ?? grant.scope).some((s) => !grant.scope.split(" ").includes(s))) throw new OAuthProblem("invalid_scope", "Scope exceeds the grant.");
    return issueTokens(grant);
  }

  throw new OAuthProblem("unsupported_grant_type", "Supported: authorization_code, refresh_token.");
}

/** Token revocation (RFC 7009). Revoking either token ends the whole connection. Unknown tokens are ignored. */
export async function revokeToken(token: string): Promise<void> {
  const row = await db.query.oauthTokens.findFirst({ where: eq(schema.oauthTokens.tokenHash, hashToken(token)) });
  if (row) await revokeGrant(row.grantId, "revoked by the app");
}

export type McpPrincipal = { user: User; grant: OAuthGrant; clientName: string };

/** Verifies an access token for the MCP endpoint. Throws OAuthError(invalid_token) for anything wrong. */
export async function verifyAccessToken(token: string): Promise<AuthInfo> {
  const invalid = (m: string) => new OAuthError(OAuthErrorCode.InvalidToken, m);
  const row = await db
    .select({ token: schema.oauthTokens, grant: schema.oauthGrants, user: schema.users, client: schema.oauthClients })
    .from(schema.oauthTokens)
    .innerJoin(schema.oauthGrants, eq(schema.oauthGrants.id, schema.oauthTokens.grantId))
    .innerJoin(schema.users, eq(schema.users.id, schema.oauthGrants.userId))
    .innerJoin(schema.oauthClients, eq(schema.oauthClients.id, schema.oauthGrants.clientId))
    .where(and(eq(schema.oauthTokens.tokenHash, hashToken(token)), eq(schema.oauthTokens.kind, "access")))
    .limit(1)
    .then((r) => r[0]);
  if (!row) throw invalid("Unknown access token");
  if (row.grant.revokedAt) throw invalid("This connection was revoked");
  if (row.token.expiresAt < now()) throw invalid("Access token expired");
  if (!isAdmin(row.user)) {
    await revokeGrant(row.grant.id, "no longer an admin");
    throw invalid("This account can no longer use the back office");
  }
  // Last use, at most once a minute.
  await db
    .update(schema.oauthGrants)
    .set({ lastUsedAt: now() })
    .where(
      and(
        eq(schema.oauthGrants.id, row.grant.id),
        or(isNull(schema.oauthGrants.lastUsedAt), lt(schema.oauthGrants.lastUsedAt, new Date(Date.now() - 60_000))),
      ),
    );
  const principal: McpPrincipal = { user: row.user, grant: row.grant, clientName: row.client.name };
  return {
    token,
    clientId: row.client.id,
    scopes: row.grant.scope.split(" "),
    expiresAt: Math.floor(row.token.expiresAt.getTime() / 1000),
    resource: new URL(row.grant.resource),
    extra: { principal },
  };
}

/** Deletes expired codes and tokens, abandoned registrations, and connections revoked long ago. */
export async function oauthHousekeeping(): Promise<void> {
  const t = now();
  await db.delete(schema.oauthCodes).where(lt(schema.oauthCodes.expiresAt, t));
  await db.delete(schema.oauthTokens).where(or(lt(schema.oauthTokens.expiresAt, t), lt(schema.oauthTokens.usedAt, new Date(Date.now() - 86_400_000))));
  await db
    .delete(schema.oauthClients)
    .where(
      and(
        eq(schema.oauthClients.kind, "dcr"),
        lt(schema.oauthClients.createdAt, new Date(Date.now() - 86_400_000)),
        sql`not exists (select 1 from ${schema.oauthGrants} where ${schema.oauthGrants.clientId} = ${schema.oauthClients.id})`,
      ),
    );
  await db.delete(schema.oauthGrants).where(lt(schema.oauthGrants.revokedAt, new Date(Date.now() - 90 * 86_400_000)));
  // Approvals that the app never turned into tokens (abandoned sign-ins).
  await db
    .delete(schema.oauthGrants)
    .where(
      and(
        isNull(schema.oauthGrants.revokedAt),
        isNull(schema.oauthGrants.lastUsedAt),
        lt(schema.oauthGrants.createdAt, new Date(Date.now() - 3_600_000)),
        sql`not exists (select 1 from ${schema.oauthTokens} where ${schema.oauthTokens.grantId} = ${schema.oauthGrants.id})`,
        sql`not exists (select 1 from ${schema.oauthCodes} where ${schema.oauthCodes.grantId} = ${schema.oauthGrants.id})`,
      ),
    );
}
