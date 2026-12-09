import "server-only";
import { log } from "./log";
import { buildOAuthProtectedResourceMetadata, type AuthMetadataOptions } from "@modelcontextprotocol/server";
import { authorizationServerMetadata, mcpResource, OAuthProblem, SCOPES } from "./oauth";
import { allow, clientKey } from "./rate-limit";

/**
 * HTTP plumbing shared by the OAuth endpoints: CORS (they take no cookies, so any origin may call them, which
 * browser-based MCP clients need), no caching, OAuth error bodies, and per-IP rate limits.
 */
export const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, MCP-Protocol-Version",
  "Access-Control-Max-Age": "86400",
};

export const preflight = () => new Response(null, { status: 204, headers: CORS });

export function json(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return Response.json(body, { status, headers: { ...CORS, "Cache-Control": "no-store", Pragma: "no-cache", ...extra } });
}

export function oauthErrorResponse(err: unknown): Response {
  if (err instanceof OAuthProblem) {
    const extra: Record<string, string> = err.status === 401 ? { "WWW-Authenticate": 'Basic realm="oauth"' } : {};
    return json({ error: err.error, error_description: err.description }, err.status, extra);
  }
  log({ level: "error", source: "auth", name: "oauth.error", error: err });
  return json({ error: "server_error", error_description: "Something went wrong." }, 500);
}

/** Per-IP limit for an endpoint; throws a 429 OAuth error when exceeded. */
export async function limit(name: string, max: number, windowSeconds: number): Promise<void> {
  const ip = (await clientKey()) ?? "unknown";
  if (!(await allow(`oauth:${name}:${ip}`, max, windowSeconds))) throw new OAuthProblem("slow_down", "Too many requests. Try again later.", 429);
}

/** Reads a form-encoded body (the OAuth standard) or, leniently, a JSON one. */
export async function readParams(req: Request): Promise<URLSearchParams> {
  const text = (await req.text()).slice(0, 20_000);
  if ((req.headers.get("content-type") ?? "").includes("application/json")) {
    try {
      const o = JSON.parse(text) as Record<string, unknown>;
      return new URLSearchParams(Object.entries(o).flatMap(([k, v]) => (typeof v === "string" ? [[k, v]] : [])));
    } catch {
      throw new OAuthProblem("invalid_request", "Malformed body.");
    }
  }
  const params = new URLSearchParams(text);
  // Public clients send client_id in the body; accept it from HTTP Basic too.
  const basic = req.headers.get("authorization");
  if (!params.get("client_id") && basic?.toLowerCase().startsWith("basic ")) {
    const decoded = Buffer.from(basic.slice(6), "base64").toString("utf8");
    const id = decodeURIComponent(decoded.split(":")[0] ?? "");
    if (id) params.set("client_id", id);
  }
  return params;
}

export function metadataOptions(): AuthMetadataOptions {
  const url = new URL(mcpResource());
  return {
    oauthMetadata: authorizationServerMetadata(),
    resourceServerUrl: url,
    scopesSupported: Object.keys(SCOPES),
    resourceName: "Loose Ends back office",
    serviceDocumentationUrl: new URL("/admin/ai", url),
    dangerouslyAllowInsecureIssuerUrl: url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname),
  };
}

export const protectedResourceMetadata = () => buildOAuthProtectedResourceMetadata(metadataOptions());
