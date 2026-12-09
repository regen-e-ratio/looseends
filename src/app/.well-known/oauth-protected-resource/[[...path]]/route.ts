import { json, preflight, protectedResourceMetadata } from "@/lib/oauth-http";

export const dynamic = "force-dynamic";

/**
 * Protected resource metadata (RFC 9728) for the MCP endpoint, at /.well-known/oauth-protected-resource/api/mcp
 * (the path-aware location) and at the root location for clients that look there.
 */
export async function GET(_req: Request, { params }: RouteContext<"/.well-known/oauth-protected-resource/[[...path]]">) {
  const { path } = await params;
  const suffix = (path ?? []).join("/");
  if (suffix !== "" && suffix !== "api/mcp") return json({ error: "not_found" }, 404);
  return json(protectedResourceMetadata());
}

export const OPTIONS = preflight;
