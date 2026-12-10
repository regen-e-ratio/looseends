import { confirmEmailAction } from "@/app/actions/identities";
import { AuthShell } from "@/components/auth-shell";
import { SubmitButton } from "@/components/submit-button";
import { Alert, LinkButton } from "@/components/ui";
import { getCurrentUser } from "@/lib/auth";
import { peekEmailVerification } from "@/lib/identities";

export const metadata = { title: "Confirm your email address" };

const ERRORS: Record<string, string> = {
  expired: "This link has expired or was already used. Links work once, for 24 hours. Add the address again in Settings.",
  wrong_account: "This link belongs to a different Loose Ends account than the one you're signed in to.",
  taken: "This address was added to another Loose Ends account meanwhile, so it can't be added to yours.",
  limit: "Your account already has the most email addresses it can have. Remove one in Settings, then try again.",
};

// Like sign-in links, the link only shows a button: email scanners that pre-open links can't confirm anything.
export default async function ConfirmEmailPage({ searchParams }: PageProps<"/auth/confirm-email">) {
  const { token, error } = await searchParams;
  const t = typeof token === "string" ? token : "";
  const [pending, user] = await Promise.all([t ? peekEmailVerification(t) : null, getCurrentUser()]);

  if (typeof error === "string" || !pending) {
    return (
      <AuthShell>
        <div className="space-y-4">
          <h1 className="text-xl font-semibold">We couldn&apos;t add this address</h1>
          <Alert tone="warning">{ERRORS[typeof error === "string" ? error : "expired"] ?? ERRORS.expired}</Alert>
          <LinkButton href={user ? "/settings#sign-in" : "/login"} className="w-full">
            {user ? "Go to Settings" : "Sign in"}
          </LinkButton>
        </div>
      </AuthShell>
    );
  }

  if (!user) {
    return (
      <AuthShell>
        <div className="space-y-4">
          <h1 className="text-xl font-semibold">Sign in to confirm</h1>
          <p className="text-stone-600">
            To add <strong>{pending.email}</strong>, first sign in to the account that asked for it (<strong>{pending.accountEmail}</strong>). We&apos;ll
            bring you back here.
          </p>
          <LinkButton href={`/login?next=${encodeURIComponent(`/auth/confirm-email?token=${t}`)}`} className="w-full">
            Sign in
          </LinkButton>
        </div>
      </AuthShell>
    );
  }

  if (user.id !== pending.userId) {
    return (
      <AuthShell>
        <div className="space-y-4">
          <h1 className="text-xl font-semibold">Wrong account</h1>
          <Alert tone="warning">{ERRORS.wrong_account} Sign out, then sign in as {pending.accountEmail} and open the link again.</Alert>
        </div>
      </AuthShell>
    );
  }

  return (
    <AuthShell>
      <form action={confirmEmailAction} className="space-y-4 text-center">
        <input type="hidden" name="token" value={t} />
        <h1 className="text-xl font-semibold">Add this email address?</h1>
        <p className="text-stone-600">
          You&apos;ll be able to sign in with <strong>{pending.email}</strong>, and check-in reminders will go to it too.
        </p>
        <SubmitButton className="w-full" pendingText="Adding…">
          Add {pending.email}
        </SubmitButton>
      </form>
    </AuthShell>
  );
}
