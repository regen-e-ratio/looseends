import { registerClient } from "@/lib/oauth";
import { json, limit, oauthErrorResponse, preflight } from "@/lib/oauth-http";
import { allow } from "@/lib/rate-limit";
import { OAuthProblem } from "@/lib/oauth";

export const dynamic = "force-dynamic";

/** Dynamic client registration (RFC 7591). Registering grants nothing: an admin still has to approve. */
export async function POST(req: Request) {
  try {
    await limit("register", 20, 3600);
    // Each registration is a stored row (unused ones are deleted after a day): a site-wide cap too.
    if (!(await allow("oauth:register:global", 200, 86_400))) throw new OAuthProblem("slow_down", "Too many registrations today. Try again tomorrow.", 429);
    let body: unknown;
    try {
      body = JSON.parse((await req.text()).slice(0, 20_000));
    } catch {
      return json({ error: "invalid_client_metadata", error_description: "The body must be JSON." }, 400);
    }
    return json(await registerClient(body), 201);
  } catch (err) {
    return oauthErrorResponse(err);
  }
}

export const OPTIONS = preflight;
