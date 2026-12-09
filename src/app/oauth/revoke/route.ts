import { revokeToken } from "@/lib/oauth";
import { json, limit, oauthErrorResponse, preflight, readParams } from "@/lib/oauth-http";

export const dynamic = "force-dynamic";

/** Token revocation (RFC 7009): always 200, whether or not the token was known. */
export async function POST(req: Request) {
  try {
    await limit("revoke", 120, 600);
    const token = (await readParams(req)).get("token");
    if (token) await revokeToken(token);
    return json({});
  } catch (err) {
    return oauthErrorResponse(err);
  }
}

export const OPTIONS = preflight;
