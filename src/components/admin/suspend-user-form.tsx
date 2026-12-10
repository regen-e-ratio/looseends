"use client";

import { useActionState } from "react";
import { adminSuspendAction, type AdminFormState } from "@/app/actions/admin";
import { SubmitButton } from "../submit-button";
import { Alert, Field, Input } from "../ui";

export function SuspendUserForm({ userId }: { userId: string }) {
  const [state, action] = useActionState<AdminFormState, FormData>(adminSuspendAction, {});
  return (
    <form action={action} className="space-y-3">
      {state.error && <Alert tone="danger">{state.error}</Alert>}
      <input type="hidden" name="userId" value={userId} />
      <Field label="Reason (kept in the audit log)" htmlFor="reason">
        <Input id="reason" name="reason" maxLength={500} autoComplete="off" placeholder="e.g. sending sign-up emails to strangers" />
      </Field>
      <SubmitButton variant="danger" pendingText="Suspending…" confirm="Suspend this account? They are signed out at once.">
        Suspend account
      </SubmitButton>
    </form>
  );
}
