"use client";

import { useActionState, useState } from "react";
import {
  addEmailAction,
  addPhoneAction,
  confirmPhoneAction,
  makePrimaryAction,
  removeIdentityAction,
  type IdentityState,
} from "@/app/actions/identities";
import { SubmitButton } from "./submit-button";
import { useSubmitWithoutReset } from "./use-submit";
import { Alert, Badge, Button, Field, Input } from "./ui";

export type MethodRow = { id: string; kind: "email" | "phone"; value: string; primary: boolean; lastUsed: string | null };

export function SignInMethods({
  methods,
  phoneAvailable,
  maxEmails,
  maxPhones,
  justAdded,
}: {
  methods: MethodRow[];
  phoneAvailable: boolean;
  maxEmails: number;
  maxPhones: number;
  justAdded?: boolean;
}) {
  const [manage, manageAction, managing] = useActionState<IdentityState, FormData>(async (prev, data) => {
    return data.get("op") === "primary" ? makePrimaryAction(prev, data) : removeIdentityAction(prev, data);
  }, {});
  const [adding, setAdding] = useState<"email" | "phone" | null>(null);
  const emails = methods.filter((m) => m.kind === "email").length;
  const phones = methods.filter((m) => m.kind === "phone").length;

  return (
    <div className="space-y-4">
      {justAdded && !manage.message && !manage.error && <Alert tone="success">Email address added. You can now sign in with it.</Alert>}
      {manage.error && <Alert tone="danger">{manage.error}</Alert>}
      {manage.message && <Alert tone="success">{manage.message}</Alert>}
      <ul className="divide-y divide-stone-100 rounded-lg border border-stone-200">
        {methods.map((m) => (
          <li key={m.id} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between" data-testid="sign-in-method">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span aria-hidden>{m.kind === "email" ? "✉️" : "💬"}</span>
                <span className="break-all font-medium">{m.value}</span>
                {m.primary && <Badge tone="green">Primary</Badge>}
              </div>
              <p className="mt-0.5 text-xs text-stone-500">
                {m.kind === "email" ? "Sign-in links and check-in reminders" : "Sign-in codes on WhatsApp"}
                {m.lastUsed ? ` · last used to sign in on ${m.lastUsed}` : ""}
              </p>
            </div>
            {!m.primary && (
              <div className="flex shrink-0 gap-2">
                {m.kind === "email" && (
                  <form action={manageAction}>
                    <input type="hidden" name="op" value="primary" />
                    <input type="hidden" name="id" value={m.id} />
                    <Button type="submit" variant="secondary" className="px-3 py-1.5 text-xs" disabled={managing}>
                      Make primary
                    </Button>
                  </form>
                )}
                <form action={manageAction}>
                  <input type="hidden" name="op" value="remove" />
                  <input type="hidden" name="id" value={m.id} />
                  <Button
                    type="submit"
                    variant="ghost"
                    className="px-3 py-1.5 text-xs text-red-700 hover:bg-red-50"
                    disabled={managing}
                    onClick={(e) => {
                      if (!window.confirm(`Remove ${m.value}? It will no longer work for signing in.`)) e.preventDefault();
                    }}
                  >
                    Remove
                  </Button>
                </form>
              </div>
            )}
          </li>
        ))}
      </ul>
      <p className="text-xs text-stone-500">
        The primary address gets receipts and renewal reminders. Check-in reminders go to every email address here, so one full inbox or spam filter
        can&apos;t make you miss them.
      </p>

      {adding === "email" ? (
        <AddEmail onDone={() => setAdding(null)} />
      ) : adding === "phone" ? (
        <AddPhone onDone={() => setAdding(null)} />
      ) : (
        <div className="flex flex-wrap gap-2">
          {emails < maxEmails && (
            <Button type="button" variant="secondary" onClick={() => setAdding("email")}>
              Add an email address
            </Button>
          )}
          {phoneAvailable && phones < maxPhones && (
            <Button type="button" variant="secondary" onClick={() => setAdding("phone")}>
              Add a phone number (WhatsApp)
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

function AddEmail({ onDone }: { onDone: () => void }) {
  const [state, action, pending] = useActionState<IdentityState, FormData>(addEmailAction, {});
  const onSubmit = useSubmitWithoutReset(action);
  if (state.message) {
    return (
      <div className="space-y-3">
        <Alert tone="success">{state.message}</Alert>
        <Button type="button" variant="ghost" onClick={onDone}>
          Done
        </Button>
      </div>
    );
  }
  return (
    <form onSubmit={onSubmit} className="space-y-3 rounded-lg border border-stone-200 p-4">
      {state.error && <Alert tone="danger">{state.error}</Alert>}
      <Field label="New email address" htmlFor="new-email" hint="We'll email it a link. It's added once you open the link while signed in here.">
        <Input id="new-email" name="email" type="email" autoComplete="email" required autoFocus placeholder="you@example.com" />
      </Field>
      <div className="flex gap-2">
        <SubmitButton pending={pending} pendingText="Sending…">
          Send confirmation link
        </SubmitButton>
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function AddPhone({ onDone }: { onDone: () => void }) {
  const [sent, request, requesting] = useActionState<IdentityState, FormData>(addPhoneAction, {});
  const [checked, confirm, confirming] = useActionState<IdentityState, FormData>(confirmPhoneAction, {});
  const onRequest = useSubmitWithoutReset(request);
  const onConfirm = useSubmitWithoutReset(confirm);

  if (checked.message) {
    return (
      <div className="space-y-3">
        <Alert tone="success">{checked.message}</Alert>
        <Button type="button" variant="ghost" onClick={onDone}>
          Done
        </Button>
      </div>
    );
  }

  if (!sent.phone) {
    return (
      <form onSubmit={onRequest} className="space-y-3 rounded-lg border border-stone-200 p-4">
        {sent.error && <Alert tone="danger">{sent.error}</Alert>}
        <Field label="Phone number" htmlFor="new-phone" hint="With its country code. It needs WhatsApp: we send a 6-digit code there.">
          <Input id="new-phone" name="phone" type="tel" autoComplete="tel" inputMode="tel" required autoFocus placeholder="+351 912 345 678" />
        </Field>
        <div className="flex gap-2">
          <SubmitButton pending={requesting} pendingText="Sending…">
            Send code on WhatsApp
          </SubmitButton>
          <Button type="button" variant="ghost" onClick={onDone}>
            Cancel
          </Button>
        </div>
      </form>
    );
  }

  return (
    <form onSubmit={onConfirm} className="space-y-3 rounded-lg border border-stone-200 p-4">
      <input type="hidden" name="phone" value={sent.phone} />
      <Alert tone="info">
        We sent a 6-digit code to <strong>{sent.masked}</strong> on WhatsApp. It expires in 10 minutes.
      </Alert>
      {checked.error && <Alert tone="danger">{checked.error}</Alert>}
      <Field label="Code" htmlFor="phone-code">
        <Input
          id="phone-code"
          name="code"
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={9}
          required
          autoFocus
          placeholder="123456"
          className="max-w-40 text-center font-mono text-lg tracking-[0.3em]"
        />
      </Field>
      <div className="flex gap-2">
        <SubmitButton pending={confirming} pendingText="Checking…">
          Add this number
        </SubmitButton>
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
