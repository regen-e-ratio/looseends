"use server";

import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { audit, isAdmin } from "@/lib/admin";
import { approve, checkAuthorizeRequest, clientRedirect } from "@/lib/oauth";

/**
 * The admin's answer on the consent page. The request is validated again from scratch (never trusted from the
 * form), and only a signed-in admin can approve. Server actions are same-origin only, and the page can't be framed.
 */
export async function answerConsentAction(formData: FormData) {
  const user = await getCurrentUser();
  const query = String(formData.get("request") ?? "");
  if (!user) redirect(`/login?next=${encodeURIComponent(`/oauth/authorize?${query}`)}`);
  const check = await checkAuthorizeRequest(new URLSearchParams(query));
  if (check.kind !== "ok") redirect(check.kind === "redirect" ? check.url : `/oauth/authorize?${query}`);
  const { request } = check;

  if (formData.get("decision") !== "allow" || !isAdmin(user)) {
    redirect(clientRedirect(request.redirectUri, { error: "access_denied", error_description: "The request was declined." }, request.state));
  }
  const { url, grant } = await approve(user, request);
  await audit(user, "mcp.connect", null, {
    grantId: grant.id,
    client: request.client.name,
    clientId: request.client.id,
    redirectHost: new URL(request.redirectUri).host,
    scope: grant.scope,
  });
  redirect(url);
}
