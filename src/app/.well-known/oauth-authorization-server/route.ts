import { authorizationServerMetadata } from "@/lib/oauth";
import { json, preflight } from "@/lib/oauth-http";

export const dynamic = "force-dynamic";

/** Authorization server metadata (RFC 8414). */
export async function GET() {
  return json(authorizationServerMetadata());
}

export const OPTIONS = preflight;
