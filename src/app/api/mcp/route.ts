import { createMcpHandler, originValidationResponse, requireBearerAuth } from "@modelcontextprotocol/server";
import { buildMcpServer } from "@/lib/mcp/server";
import { DEFAULT_SCOPE, mcpResource, protectedResourceMetadataUrl, verifyAccessToken, type McpPrincipal } from "@/lib/oauth";
import { allow } from "@/lib/rate-limit";
import { appUrl } from "@/lib/config";
import { log, observed } from "@/lib/log";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * The back office's MCP endpoint (Streamable HTTP, stateless). Every request needs an OAuth access token issued
 * by this app for this endpoint; without one the answer is 401 with a WWW-Authenticate challenge pointing to the
 * protected resource metadata, which is how MCP clients discover where to sign in.
 */
const handler = createMcpHandler((ctx) => buildMcpServer(ctx.authInfo), {
  onerror: (err) => log({ level: "error", source: "mcp", name: "mcp.error", error: err, route: "/api/mcp" }),
  maxRequestBodySize: 256 * 1024,
});

async function serve(request: Request): Promise<Response> {
  // Browsers may only call it from our own pages (MCP clients are not browsers and send no Origin).
  const badOrigin = originValidationResponse(request, [new URL(appUrl()).hostname]);
  if (badOrigin) return badOrigin;

  const auth = await requireBearerAuth({
    verifier: { verifyAccessToken },
    requiredScopes: [DEFAULT_SCOPE],
    resourceMetadataUrl: protectedResourceMetadataUrl(),
    expectedResource: new URL(mcpResource()),
  })(request);
  if (auth instanceof Response) return auth;

  const { grant } = auth.extra!.principal as McpPrincipal;
  if (!(await allow(`mcp:grant:${grant.id}`, 600, 600))) {
    return Response.json({ error: "rate_limited", error_description: "Too many requests; try again in a few minutes." }, { status: 429, headers: { "Retry-After": "60" } });
  }
  return handler.fetch(request, { authInfo: auth });
}

const observedServe = observed("mcp", serve, { slowMs: 10_000 });
export const POST = observedServe;
export const GET = observedServe;
export const DELETE = observedServe;
