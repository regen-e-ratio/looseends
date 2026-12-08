import type { ReactNode } from "react";
import { SubmitButton } from "../submit-button";

/** A one-click back-office operation: a small form posting `op` (and ids) to a server action. */
export function OpButton({
  action,
  fields,
  children,
  confirm,
  variant = "secondary",
}: {
  action: (formData: FormData) => Promise<void>;
  fields: Record<string, string>;
  children: ReactNode;
  confirm?: string;
  variant?: "primary" | "secondary" | "danger";
}) {
  return (
    <form action={action}>
      {Object.entries(fields).map(([k, v]) => (
        <input key={k} type="hidden" name={k} value={v} />
      ))}
      <SubmitButton variant={variant} confirm={confirm} pendingText="Working…" className="px-3 py-1.5 text-xs">
        {children}
      </SubmitButton>
    </form>
  );
}
