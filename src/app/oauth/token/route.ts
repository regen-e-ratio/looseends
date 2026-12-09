import { tokenRequest } from "@/lib/oauth";
import { json, limit, oauthErrorResponse, preflight, readParams } from "@/lib/oauth-http";

export const dynamic = "force-dynamic";

/** Token endpoint: exchanges an authorization code (with its PKCE verifier) or a refresh token. */
export async function POST(req: Request) {
  try {
    await limit("token", 120, 600);
    return json(await tokenRequest(await readParams(req)));
  } catch (err) {
    return oauthErrorResponse(err);
  }
}

export const OPTIONS = preflight;
