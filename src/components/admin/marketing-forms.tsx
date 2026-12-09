"use client";

import { useActionState, useEffect, useRef, useState, type ReactNode } from "react";
import type { AdminFormState } from "@/app/actions/admin";
import { CURRENCIES, PLATFORMS, suggestContent, toTrackValue, trackingLink } from "@/lib/marketing-rules";
import { useSubmitWithoutReset } from "../use-submit";
import { SubmitButton } from "../submit-button";
import { Alert, Button, Field, Input, Select, Textarea } from "../ui";

type Action = (state: AdminFormState, data: FormData) => Promise<AdminFormState>;

/** A form posting to a server action; keeps what was typed on an error, clears itself after a success. */
export function ActionForm({ action, children, submit, className }: { action: Action; children: ReactNode; submit: string; className?: string }) {
  const [state, dispatch, pending] = useActionState(action, {});
  const ref = useRef<HTMLFormElement>(null);
  const onSubmit = useSubmitWithoutReset(dispatch);
  useEffect(() => {
    if (state.ok) ref.current?.reset();
  }, [state]);
  return (
    <form ref={ref} onSubmit={onSubmit} className={className ?? "space-y-4"}>
      {state.error && <Alert tone="danger" className="col-span-full">{state.error}</Alert>}
      {state.ok && <Alert tone="success" className="col-span-full">{state.ok}</Alert>}
      {children}
      <SubmitButton pending={pending}>{submit}</SubmitButton>
    </form>
  );
}

export function CopyButton({ text, label = "Copy link" }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      type="button"
      variant="secondary"
      className="px-2.5 py-1 text-xs"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
        } catch {
          window.prompt("Copy this link:", text);
        }
      }}
    >
      {copied ? "Copied ✓" : label}
    </Button>
  );
}

export type CampaignValues = {
  id?: string;
  name: string;
  utmCampaign: string;
  audience: string;
  startsOn: string;
  endsOn: string;
  budget: string;
  currency: string;
  notes: string;
};

export function CampaignForm({ action, values, audiences, submit }: { action: Action; values: CampaignValues; audiences: { slug: string; name: string }[]; submit: string }) {
  const [key, setKey] = useState(values.utmCampaign);
  return (
    <ActionForm action={action} submit={submit}>
      {values.id && <input type="hidden" name="id" value={values.id} />}
      <div className="grid gap-4 md:grid-cols-2">
        <Field label="Name" htmlFor="name" hint="For you: what is this campaign testing?">
          <Input id="name" name="name" defaultValue={values.name} placeholder="Investors test, December" required />
        </Field>
        <Field
          label="Tracking name (utm_campaign)"
          htmlFor="utmCampaign"
          hint={
            <>
              Goes into every ad link. Convention: year-month-audience-purpose. Becomes <code className="font-mono">{toTrackValue(key) ?? "…"}</code>
              {values.id && <strong> Changing it breaks links already in ads.</strong>}
            </>
          }
        >
          <Input id="utmCampaign" name="utmCampaign" value={key} onChange={(e) => setKey(e.target.value)} className="font-mono" required />
        </Field>
        <Field label="Landing page" htmlFor="audience" hint="Which audience's ad pages the ads link to. Each ad then picks a design.">
          <Select id="audience" name="audience" defaultValue={values.audience}>
            {audiences.map((a) => (
              <option key={a.slug} value={a.slug}>
                {a.name} (/for/{a.slug})
              </option>
            ))}
          </Select>
        </Field>
        <div className="grid grid-cols-[1fr_6rem] gap-2">
          <Field label="Total budget" htmlFor="budget" hint="What you plan to spend in all.">
            <Input id="budget" name="budget" defaultValue={values.budget} inputMode="decimal" placeholder="1000" />
          </Field>
          <Field label="Currency" htmlFor="currency">
            <Select id="currency" name="currency" defaultValue={values.currency}>
              {CURRENCIES.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </Select>
          </Field>
        </div>
        <Field label="Starts" htmlFor="startsOn">
          <Input id="startsOn" name="startsOn" type="date" defaultValue={values.startsOn} required />
        </Field>
        <Field label="Ends (optional)" htmlFor="endsOn" hint="Results keep counting afterwards: people subscribe weeks later.">
          <Input id="endsOn" name="endsOn" type="date" defaultValue={values.endsOn} />
        </Field>
      </div>
      <Field label="Notes" htmlFor="notes" hint="Targeting, ad texts, what you learned. Visible to admins and the AI connector.">
        <Textarea id="notes" name="notes" defaultValue={values.notes} />
      </Field>
    </ActionForm>
  );
}

export function AdForm({ action, campaignId, campaign, audience, variants, base }: { action: Action; campaignId: string; campaign: string; audience: string; variants: { id: string; label: string }[]; base: string }) {
  const [source, setSource] = useState("reddit");
  const [variant, setVariant] = useState(variants[0]?.id ?? "a");
  const [where, setWhere] = useState("");
  const [content, setContent] = useState("");
  const auto = suggestContent(toTrackValue(source) ?? "", variant, where);
  const final = toTrackValue(content) ?? auto;
  return (
    <ActionForm action={action} submit="Add ad">
      <input type="hidden" name="campaignId" value={campaignId} />
      <div className="grid gap-4 md:grid-cols-3">
        <Field label="Platform (utm_source)" htmlFor="source">
          <Input id="source" name="source" list="platforms" value={source} onChange={(e) => setSource(e.target.value)} className="font-mono" required />
          <datalist id="platforms">
            {PLATFORMS.map((p) => (
              <option key={p} value={p} />
            ))}
          </datalist>
        </Field>
        <Field label="Landing design" htmlFor="variant">
          <Select id="variant" name="variant" value={variant} onChange={(e) => setVariant(e.target.value)}>
            {variants.map((v) => (
              <option key={v.id} value={v.id}>
                {v.id.toUpperCase()}: {v.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Where it runs (short)" htmlFor="where" hint="e.g. personalfinance, keywords, feed">
          <Input id="where" value={where} onChange={(e) => setWhere(e.target.value)} />
        </Field>
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <Field label="Ad name (utm_content)" htmlFor="content" hint="Unique in this campaign. Leave as suggested unless you have a reason.">
          <Input id="content" name={content ? "content" : undefined} value={content} placeholder={auto} onChange={(e) => setContent(e.target.value)} className="font-mono" />
          {!content && <input type="hidden" name="content" value={auto} />}
        </Field>
        <Field label="Description (optional)" htmlFor="label" hint="Targeting, headline: anything to recognise it later.">
          <Input id="label" name="label" />
        </Field>
      </div>
      <p className="break-all rounded-lg bg-stone-50 p-3 font-mono text-xs text-stone-600">
        {trackingLink(base, { audience, variant, source: toTrackValue(source) ?? "…", campaign, content: final || "…" })}
      </p>
    </ActionForm>
  );
}

export function SpendForm({ action, campaignId, targets, today }: { action: Action; campaignId: string; targets: { value: string; label: string }[]; today: string }) {
  return (
    <ActionForm action={action} submit="Save spend" className="grid items-end gap-3 md:grid-cols-[2fr_1fr_1fr_2fr_auto]">
      <input type="hidden" name="campaignId" value={campaignId} />
      <Field label="Spent on" htmlFor="target">
        <Select id="target" name="target">
          {targets.map((t) => (
            <option key={t.value} value={t.value}>
              {t.label}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Amount" htmlFor="amount">
        <Input id="amount" name="amount" inputMode="decimal" placeholder="42.50" required />
      </Field>
      <Field label="Up to (date)" htmlFor="spentOn">
        <Input id="spentOn" name="spentOn" type="date" defaultValue={today} required />
      </Field>
      <Field label="Note (optional)" htmlFor="note">
        <Input id="note" name="note" placeholder="week 1" />
      </Field>
    </ActionForm>
  );
}
