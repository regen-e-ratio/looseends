"use client";

import Link from "next/link";
import { useActionState, useState } from "react";
import {
  requestLoginAction,
  requestPhoneLoginAction,
  verifyPhoneLoginAction,
  type LoginState,
  type PhoneLoginState,
} from "@/app/actions/auth";
import { SubmitButton } from "@/components/submit-button";
import { useSubmitWithoutReset } from "@/components/use-submit";
import { Alert, Field, Input, cx } from "@/components/ui";

type Method = "email" | "phone";

export function LoginForm({ attribution = {}, phoneAvailable = false }: { attribution?: Record<string, string>; phoneAvailable?: boolean }) {
  const [method, setMethod] = useState<Method>("email");
  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-semibold">Sign in or create your vault</h1>
        <p className="mt-1 text-sm text-stone-600">
          No password needed.{" "}
          {method === "email" ? "We'll email you a secure sign-in link." : "We'll send you a code on WhatsApp."}
        </p>
      </div>
      {phoneAvailable && (
        <div role="tablist" aria-label="How to sign in" className="grid grid-cols-2 gap-1 rounded-lg bg-stone-100 p-1 text-sm">
          {(["email", "phone"] as const).map((m) => (
            <button
              key={m}
              type="button"
              role="tab"
              aria-selected={method === m}
              onClick={() => setMethod(m)}
              className={cx("rounded-md px-3 py-1.5 font-medium transition", method === m ? "bg-white text-stone-900 shadow-sm" : "text-stone-600 hover:text-stone-900")}
            >
              {m === "email" ? "Email" : "Phone (WhatsApp)"}
            </button>
          ))}
        </div>
      )}
      {method === "email" ? <EmailForm attribution={attribution} /> : <PhoneForm next={attribution.next} />}
      <p className="text-center text-xs text-stone-500">
        By continuing, you agree to the{" "}
        <Link href="/terms" className="underline hover:text-stone-700">
          Terms
        </Link>{" "}
        and the{" "}
        <Link href="/privacy" className="underline hover:text-stone-700">
          Privacy notice
        </Link>
        .
      </p>
    </div>
  );
}

function EmailForm({ attribution }: { attribution: Record<string, string> }) {
  const [state, action, pending] = useActionState<LoginState, FormData>(requestLoginAction, {});
  const onSubmit = useSubmitWithoutReset(action);

  if (state.sentTo) {
    return (
      <div className="space-y-3 text-center">
        <div className="text-4xl">📬</div>
        <h2 className="text-lg font-semibold">Check your email</h2>
        <p className="text-stone-600">
          We sent a sign-in link to <strong>{state.sentTo}</strong>. It expires in 20 minutes.
        </p>
        <p className="text-sm text-stone-500">Can&apos;t find it? Check your spam folder, or reload this page to try again.</p>
      </div>
    );
  }

  return (
    <form onSubmit={onSubmit} className="space-y-5">
      {Object.entries(attribution).map(([k, v]) => (
        <input key={k} type="hidden" name={k} value={v} />
      ))}
      {state.error && <Alert tone="danger">{state.error}</Alert>}
      <Field label="Email address" htmlFor="email" hint="Any email address on your account works.">
        <Input id="email" name="email" type="email" autoComplete="email" required autoFocus placeholder="you@example.com" />
      </Field>
      <SubmitButton className="w-full" pendingText="Sending…" pending={pending}>
        Email me a sign-in link
      </SubmitButton>
    </form>
  );
}

function PhoneForm({ next }: { next?: string }) {
  const [sent, request, requesting] = useActionState<PhoneLoginState, FormData>(requestPhoneLoginAction, {});
  const [checked, verify, verifying] = useActionState<PhoneLoginState, FormData>(verifyPhoneLoginAction, {});
  const onRequest = useSubmitWithoutReset(request);
  const onVerify = useSubmitWithoutReset(verify);

  if (!sent.phone) {
    return (
      <form onSubmit={onRequest} className="space-y-5">
        {sent.error && <Alert tone="danger">{sent.error}</Alert>}
        <Field label="Phone number" htmlFor="phone" hint="A number you added in Settings, with its country code. New here? Sign up with your email first.">
          <Input id="phone" name="phone" type="tel" autoComplete="tel" inputMode="tel" required autoFocus placeholder="+351 912 345 678" />
        </Field>
        <SubmitButton className="w-full" pendingText="Sending…" pending={requesting}>
          Send me a code on WhatsApp
        </SubmitButton>
      </form>
    );
  }

  return (
    <form onSubmit={onVerify} className="space-y-5">
      <input type="hidden" name="phone" value={sent.phone} />
      {next && <input type="hidden" name="next" value={next} />}
      <Alert tone="info">
        If <strong>{sent.masked}</strong> is on a Loose Ends account, we sent it a 6-digit code on WhatsApp. It expires in 10 minutes.
      </Alert>
      {checked.error && <Alert tone="danger">{checked.error}</Alert>}
      <Field label="Code" htmlFor="code">
        <Input
          id="code"
          name="code"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9 ]*"
          maxLength={9}
          required
          autoFocus
          placeholder="123456"
          className="text-center font-mono text-lg tracking-[0.3em]"
        />
      </Field>
      <SubmitButton className="w-full" pendingText="Checking…" pending={verifying}>
        Sign in
      </SubmitButton>
      <p className="text-center text-sm text-stone-500">
        No message? Reload this page to try again, or use your email address.
      </p>
    </form>
  );
}
