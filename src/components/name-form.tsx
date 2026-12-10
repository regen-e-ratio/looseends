"use client";

import { useActionState } from "react";
import { saveNameAction } from "@/app/actions/settings";
import type { FormState } from "@/app/actions/vault";
import { SubmitButton } from "./submit-button";
import { Alert, Field, Input } from "./ui";

export function NameForm({ defaultValue, submitLabel = "Save" }: { defaultValue: string; submitLabel?: string }) {
  const [state, action] = useActionState<FormState, FormData>(saveNameAction, {});
  return (
    <form action={action} className="space-y-4">
      {state.error && <Alert tone="danger">{state.error}</Alert>}
      <Field label="Your full name" htmlFor="name" hint={state.fieldErrors?.name?.[0]}>
        <Input id="name" name="name" defaultValue={defaultValue} required maxLength={120} autoComplete="name" placeholder="Jane Doe" />
      </Field>
      <SubmitButton>{submitLabel}</SubmitButton>
    </form>
  );
}
