"use client";

import { useActionState } from "react";
import { adminDeleteUserAction, type AdminFormState } from "@/app/actions/admin";
import { SubmitButton } from "../submit-button";
import { Alert, Field, Input } from "../ui";

export function DeleteUserForm({ userId, email }: { userId: string; email: string }) {
  const [state, action] = useActionState<AdminFormState, FormData>(adminDeleteUserAction, {});
  return (
    <form action={action} className="space-y-3">
      {state.error && <Alert tone="danger">{state.error}</Alert>}
      <input type="hidden" name="userId" value={userId} />
      <Field label={`Type ${email} to delete this account, its vault and contacts`} htmlFor="confirm">
        <Input id="confirm" name="confirm" autoComplete="off" className="max-w-sm" />
      </Field>
      <SubmitButton variant="danger" pendingText="Deleting…">
        Delete account
      </SubmitButton>
    </form>
  );
}
