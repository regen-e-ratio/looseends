import { redirect } from "next/navigation";
import { AuthShell } from "@/components/auth-shell";
import { getCurrentUser } from "@/lib/auth";
import { LoginForm } from "./login-form";
import { safeNextPath } from "@/lib/oauth";
import { phoneSignInAvailable } from "@/lib/messaging";
import { Alert } from "@/components/ui";
import { SUPPORT_EMAIL } from "@/lib/config";

export const metadata = { title: "Sign in" };

const FORWARDED = ["from", "utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"];

export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  const sp = await searchParams;
  const next = safeNextPath(sp.next);
  if (await getCurrentUser()) redirect(next ?? "/dashboard");
  // Landing page + ad attribution, passed through the form (validated server-side before storing).
  const attribution = Object.fromEntries(
    FORWARDED.flatMap((k) => (typeof sp[k] === "string" ? [[k, (sp[k] as string).slice(0, 100)]] : [])),
  );
  if (next) attribution.next = next;
  return (
    <AuthShell>
      {sp.suspended && (
        <Alert tone="danger" className="mb-5">
          This account is suspended, so it can&apos;t be used to sign in. If you think this is a mistake, write to {SUPPORT_EMAIL}.
        </Alert>
      )}
      <LoginForm attribution={attribution} phoneAvailable={phoneSignInAvailable()} />
    </AuthShell>
  );
}
