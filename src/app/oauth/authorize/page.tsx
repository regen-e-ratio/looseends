import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { answerConsentAction } from "@/app/actions/oauth";
import { AuthShell } from "@/components/auth-shell";
import { SubmitButton } from "@/components/submit-button";
import { Alert } from "@/components/ui";
import { getCurrentUser } from "@/lib/auth";
import { isAdmin } from "@/lib/admin";
import { checkAuthorizeRequest, SCOPES } from "@/lib/oauth";

export const metadata: Metadata = { title: "Connect an app", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

/** OAuth consent: an admin lets an app (Claude) use the back office through the MCP server. */
export default async function AuthorizePage({ searchParams }: PageProps<"/oauth/authorize">) {
  const sp = await searchParams;
  // OAuth parameters must not repeat (RFC 6749 §3.1).
  if (Object.values(sp).some((v) => Array.isArray(v))) return <Problem message="The request repeats a parameter." />;
  const query = new URLSearchParams(sp as Record<string, string>).toString();

  const check = await checkAuthorizeRequest(new URLSearchParams(query));
  if (check.kind === "fatal") return <Problem message={check.message} />;
  if (check.kind === "redirect") redirect(check.url);
  const { client, redirectUri, scopes } = check.request;

  const user = await getCurrentUser();
  if (!user) redirect(`/login?next=${encodeURIComponent(`/oauth/authorize?${query}`)}`);
  if (!isAdmin(user)) return <Problem message="Only back-office admins can connect apps. You're signed in with an account that isn't one." />;

  return (
    <AuthShell>
      <form action={answerConsentAction} className="space-y-5">
        <input type="hidden" name="request" value={query} />
        <div>
          <h1 className="text-xl font-semibold">Connect {client.name} to the back office?</h1>
          <p className="mt-1 text-sm text-stone-600">
            Signed in as <strong>{user.email}</strong>. {client.name} will act with your back-office access.
          </p>
        </div>
        <div className="rounded-lg border border-stone-200 bg-stone-50 p-4 text-sm">
          <div className="font-medium">It will be able to</div>
          <ul className="mt-1 list-disc space-y-1 pl-5 text-stone-700">
            {scopes.map((s) => (
              <li key={s}>{SCOPES[s]}</li>
            ))}
          </ul>
          <div className="mt-3 font-medium">It will not be able to</div>
          <ul className="mt-1 list-disc space-y-1 pl-5 text-stone-700">
            <li>Change, send or delete anything</li>
            <li>Read vault contents or personal messages (they stay encrypted)</li>
          </ul>
        </div>
        <p className="text-sm text-stone-600">
          After you allow it, you go back to <strong>{new URL(redirectUri).host}</strong>. You can disconnect it at any time in Back office →
          AI access.
        </p>
        <Alert tone="warning">Only allow this if you started connecting from {client.name} yourself just now.</Alert>
        <div className="flex gap-3">
          <SubmitButton name="decision" value="allow" className="flex-1" pendingText="Connecting…">
            Allow
          </SubmitButton>
          <SubmitButton name="decision" value="deny" variant="secondary" className="flex-1" pendingText="…">
            Deny
          </SubmitButton>
        </div>
      </form>
    </AuthShell>
  );
}

function Problem({ message }: { message: string }) {
  return (
    <AuthShell>
      <h1 className="text-xl font-semibold">Can&apos;t connect this app</h1>
      <Alert tone="danger" className="mt-4">
        {message}
      </Alert>
    </AuthShell>
  );
}
