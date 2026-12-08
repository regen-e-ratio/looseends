"use client";

import { useActionState } from "react";
import { adminSaveRowAction, type AdminFormState } from "@/app/actions/admin";
import { SubmitButton } from "../submit-button";
import { Alert, Input, Select } from "../ui";

export type EditField = {
  key: string;
  column: string;
  kind: "text" | "bool" | "int" | "time" | "uuid" | "json";
  nullable: boolean;
  value: string;
  isNull: boolean;
  options?: readonly string[];
};

/** Edits a row's editable fields. Only fields whose value changed are saved. */
export function RowEditor({ table, id, fields }: { table: string; id: string; fields: EditField[] }) {
  const [state, action] = useActionState<AdminFormState, FormData>(adminSaveRowAction, {});
  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="table" value={table} />
      <input type="hidden" name="id" value={id} />
      {state.error && <Alert tone="danger">{state.error}</Alert>}
      {state.ok && <Alert tone="success">{state.ok}</Alert>}
      <div className="grid gap-x-6 gap-y-3 md:grid-cols-2">
        {fields.map((f) => (
          <div key={f.key} className="space-y-1">
            <input type="hidden" name={`present_${f.key}`} value="1" />
            <div className="flex items-center justify-between gap-2">
              <label htmlFor={`f_${f.key}`} className="font-mono text-xs font-medium text-stone-700">
                {f.column}
                <span className="ml-2 font-sans font-normal text-stone-400">{f.kind === "time" ? "UTC" : f.kind}</span>
              </label>
              {f.nullable && f.kind !== "bool" && (
                <label className="flex items-center gap-1 text-xs text-stone-500">
                  <input type="checkbox" name={`null_${f.key}`} defaultChecked={f.isNull} /> null
                </label>
              )}
            </div>
            {f.kind === "bool" ? (
              <label className="flex items-center gap-2 py-2 text-sm">
                <input id={`f_${f.key}`} type="checkbox" name={`f_${f.key}`} defaultChecked={f.value === "true"} /> true
              </label>
            ) : f.options ? (
              <Select id={`f_${f.key}`} name={`f_${f.key}`} defaultValue={f.value}>
                {f.options.map((o) => (
                  <option key={o}>{o}</option>
                ))}
              </Select>
            ) : (
              <Input
                id={`f_${f.key}`}
                name={`f_${f.key}`}
                defaultValue={f.value}
                type={f.kind === "int" ? "number" : "text"}
                placeholder={f.kind === "time" ? "2026-12-08T09:30:00" : undefined}
                className="font-mono"
              />
            )}
          </div>
        ))}
      </div>
      <SubmitButton pendingText="Saving…">Save changes</SubmitButton>
    </form>
  );
}
