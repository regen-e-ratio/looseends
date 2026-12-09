import Link from "next/link";
import { notFound } from "next/navigation";
import { addAdAction, addSpendAction, adOpAction, deleteSpendAction } from "@/app/actions/marketing";
import { getAudience } from "@/marketing";
import { fmt, requireAdmin } from "@/lib/admin";
import { isUuid } from "@/lib/admin-queries";
import { checkoutSettings } from "@/lib/billing";
import { appUrl, PLAN } from "@/lib/config";
import { campaignDetail } from "@/lib/marketing";
import { formatMoney, pct, trackingLink } from "@/lib/marketing-rules";
import { Alert, Badge, Card, LinkButton } from "@/components/ui";
import { DataTable, Dl, Td } from "@/components/admin/table";
import { OpButton } from "@/components/admin/op-button";
import { AdviceText, FunnelTable, Stat, StateBadge } from "@/components/admin/marketing";
import { AdForm, CopyButton, SpendForm } from "@/components/admin/marketing-forms";

export const dynamic = "force-dynamic";

const H2 = ({ children, hint }: { children: React.ReactNode; hint?: React.ReactNode }) => (
  <div className="mb-3">
    <h2 className="font-semibold">{children}</h2>
    {hint && <p className="mt-0.5 text-sm text-stone-600">{hint}</p>}
  </div>
);

export default async function CampaignPage({ params, searchParams }: PageProps<"/admin/marketing/[id]">) {
  await requireAdmin();
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const sp = await searchParams;
  const d = await campaignDetail(id);
  if (!d) notFound();
  const { campaign: c, totals: t } = d;
  const cur = c.currency;
  const audience = getAudience(c.audience);
  const base = appUrl();
  const today = new Date().toISOString().slice(0, 10);
  const lastSpend = d.spend[0]?.spentOn;
  const daysSinceSpend = lastSpend ? Math.floor((Date.parse(today) - Date.parse(lastSpend)) / 86_400_000) : null;
  const payments = checkoutSettings()?.environment;
  // The yearly price, for a rough first-year revenue figure.
  const price = Number((cur === "EUR" ? PLAN.eur : PLAN.usd).replace(/[^\d.]/g, "")) * 100;

  // What to do next, in order.
  const todo: React.ReactNode[] = [];
  if (!d.ads.length) todo.push(<>Add the first ad below, then paste its tracking link into the ad platform as the ad&apos;s destination URL.</>);
  if (d.state === "running" && d.ads.length && (daysSinceSpend === null || daysSinceSpend >= 7))
    todo.push(<>Enter spend: {lastSpend ? `the last entry covers up to ${lastSpend}` : "nothing entered yet"}. Copy each ad&apos;s amount from the platform&apos;s dashboard.</>);
  if (d.state === "running" && d.byAd.some((r) => r.ad && !r.ad.paused && r.advice.tone === "red"))
    todo.push(<>An ad has spent enough with no sign-ups: pause it in the ad platform, then mark it paused below.</>);
  if (d.state === "planned") todo.push(<>Starts {c.startsOn}. Check the guide&apos;s launch checklist before then.</>);

  return (
    <div className="space-y-6">
      <div>
        <Link href="/admin/marketing" className="text-sm text-stone-500 hover:underline">
          ← Marketing
        </Link>
        <div className="mt-1 flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-semibold tracking-tight">{c.name}</h1>
          <StateBadge state={d.state} />
          <LinkButton href={`/admin/marketing/${c.id}/edit`} variant="secondary" className="ml-auto px-3 py-1.5 text-xs">
            Edit
          </LinkButton>
        </div>
      </div>
      {sp.created && <Alert tone="success">Campaign created. Next: add one ad per placement below and use each ad&apos;s link.</Alert>}
      {sp.saved && <Alert tone="success">Saved.</Alert>}
      {payments !== "production" && (
        <Alert tone="warning">
          Payments aren&apos;t live {payments === "sandbox" ? "(Paddle sandbox)" : "(Paddle isn't set up)"}: nobody can subscribe yet, so judge this campaign on
          sign-ups and activation. See SETUP.md, step 7.
        </Alert>
      )}
      {todo.length > 0 && (
        <Alert tone="info">
          <strong>Next steps</strong>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">
            {todo.map((x, i) => (
              <li key={i}>{x}</li>
            ))}
          </ul>
        </Alert>
      )}

      <Card>
        <Dl
          rows={[
            ["Tracking name", <span key="k" className="font-mono">{c.utmCampaign}</span>],
            ["Landing page", `${audience?.name ?? c.audience} (/for/${c.audience})`],
            ["Dates", `${c.startsOn} → ${c.endsOn ?? "open-ended"}`],
            ["Budget", `${formatMoney(t.spendCents, cur)} spent of ${formatMoney(c.budgetCents, cur)}${c.budgetCents ? ` (${pct(t.spendCents, c.budgetCents)})` : ""}`],
            ["Created", `${fmt(c.createdAt)}${c.createdBy ? ` by ${c.createdBy}` : ""}`],
            ...(c.notes ? ([["Notes", <span key="n" className="whitespace-pre-wrap font-normal">{c.notes}</span>]] as [string, React.ReactNode][]) : []),
          ]}
        />
      </Card>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4 lg:grid-cols-7">
        <Stat label="Spent" value={formatMoney(t.spendCents, cur)} hint={c.budgetCents ? `of ${formatMoney(c.budgetCents, cur)}` : undefined} />
        <Stat label="Visits" value={t.visits} />
        <Stat label="Sign-ups" value={t.signups} hint={`${pct(t.signups, t.visits)} of visits`} />
        <Stat label="Activated" value={t.activated} hint={`${pct(t.activated, t.signups)} of sign-ups`} />
        <Stat label="Subscribed" value={t.subscribed} hint={t.subscribed ? `≈ ${formatMoney(t.subscribed * price, cur)} a year` : undefined} />
        <Stat label="Per sign-up" value={formatMoney(t.costPerSignup, cur)} />
        <Stat label="Per activated" value={formatMoney(t.costPerActivated, cur)} hint={<AdviceText advice={t.advice} />} />
      </div>

      <section>
        <H2 hint="One row per ad or placement. Use each ad's own link as its destination URL in the ad platform: that's how its results are told apart.">Ads and tracking links</H2>
        <DataTable head={["Ad (utm_content)", "Platform", "Design", "Description", "Link", "Visits", "Sign-ups", "Activated", ""]} empty={!d.ads.length}>
          {d.ads.map((a) => {
            const link = trackingLink(base, { audience: c.audience, variant: a.variant, source: a.source, campaign: c.utmCampaign, content: a.content });
            const r = d.byAd.find((x) => x.key === a.content);
            return (
              <tr key={a.id} className={a.paused ? "opacity-60" : undefined}>
                <Td mono>
                  {a.content} {a.paused && <Badge>paused</Badge>}
                </Td>
                <Td>{a.source}</Td>
                <Td>
                  <Link href={`/for/${c.audience}/${a.variant}`} target="_blank" className="text-teal-700 hover:underline">
                    {a.variant.toUpperCase()}
                  </Link>
                </Td>
                <Td className="max-w-64 text-xs text-stone-600">{a.label}</Td>
                <Td>
                  <CopyButton text={link} />
                  <span className="sr-only" data-testid="ad-link">
                    {link}
                  </span>
                </Td>
                <Td>{r?.visits ?? 0}</Td>
                <Td>{r?.signups ?? 0}</Td>
                <Td>{r?.activated ?? 0}</Td>
                <Td>
                  <div className="flex gap-1">
                    <OpButton action={adOpAction} fields={{ adId: a.id, op: a.paused ? "resume" : "pause" }}>
                      {a.paused ? "Resume" : "Mark paused"}
                    </OpButton>
                    <OpButton action={adOpAction} fields={{ adId: a.id, op: "delete" }} variant="danger" confirm={`Remove "${a.content}"? Its link keeps counting under this campaign, but shows as unregistered.`}>
                      Remove
                    </OpButton>
                  </div>
                </Td>
              </tr>
            );
          })}
        </DataTable>
        <Card className="mt-3">
          <h3 className="mb-3 text-sm font-semibold">Add an ad</h3>
          <AdForm
            action={addAdAction}
            campaignId={c.id}
            campaign={c.utmCampaign}
            audience={c.audience}
            base={base}
            variants={(audience?.variants ?? []).map((v) => ({ id: v.id, label: v.name }))}
          />
        </Card>
      </section>

      <section>
        <H2 hint="Copy what each platform's dashboard says you spent, per ad if you can (per platform is fine). Weekly is enough; the date is the last day the amount covers.">Spend</H2>
        <Card className="space-y-4">
          <SpendForm
            action={addSpendAction}
            campaignId={c.id}
            today={today}
            targets={[
              ...d.ads.map((a) => ({ value: `ad:${a.id}`, label: `${a.content} (${a.source})` })),
              ...[...new Set(d.ads.map((a) => a.source))].map((s) => ({ value: `source:${s}`, label: `${s}: whole platform, not per ad` })),
            ]}
          />
          {d.spend.length > 0 && (
            <DataTable head={["Up to", "Spent on", "Amount", "Note", "Entered", ""]}>
              {d.spend.map((s) => (
                <tr key={s.id}>
                  <Td className="whitespace-nowrap">{s.spentOn}</Td>
                  <Td mono>{d.ads.find((a) => a.id === s.adId)?.content ?? `${s.source} (platform)`}</Td>
                  <Td>{formatMoney(s.amountCents, cur)}</Td>
                  <Td className="text-xs text-stone-600">{s.note}</Td>
                  <Td className="text-xs text-stone-500">
                    {fmt(s.createdAt)} {s.createdBy}
                  </Td>
                  <Td>
                    <OpButton action={deleteSpendAction} fields={{ spendId: s.id }} variant="danger" confirm="Delete this spend entry?">
                      Delete
                    </OpButton>
                  </Td>
                </tr>
              ))}
            </DataTable>
          )}
        </Card>
      </section>

      <section>
        <H2 hint="Judge by cost per activated user (signed up, added something to the vault and a trusted contact), not by clicks.">Results by ad</H2>
        <FunnelTable first="Ad" rows={d.byAd} currency={cur} label={(r) => <>{r.key || "(no utm_content)"}{!d.ads.some((a) => a.content === r.key) && <span className="ml-1 text-amber-700">· not registered</span>}</>} />
        {d.unassignedSpend > 0 && <p className="mt-2 text-xs text-stone-500">{formatMoney(d.unassignedSpend, cur)} was entered per platform rather than per ad: it counts in the platform table, not here.</p>}
      </section>
      <section>
        <H2>Results by platform</H2>
        <FunnelTable first="Platform" rows={d.bySource} currency={cur} />
      </section>
      <section>
        <H2 hint="Which landing page design turns visits into sign-ups best.">Results by landing design</H2>
        <FunnelTable first="Design" rows={d.byVariant} currency={cur} label={(r) => r.key.toUpperCase()} />
      </section>

      <section>
        <H2>Day by day</H2>
        <DataTable head={["Day", "Visits", "Sign-ups", "Spend entered"]} empty={!d.daily.length}>
          {d.daily.slice(0, 60).map((x) => (
            <tr key={x.day}>
              <Td className="whitespace-nowrap">{x.day}</Td>
              <Td>{x.visits}</Td>
              <Td>{x.signups}</Td>
              <Td>{x.spendCents ? formatMoney(x.spendCents, cur) : ""}</Td>
            </tr>
          ))}
        </DataTable>
      </section>

      <Card className="text-sm text-stone-600">
        <strong className="text-stone-800">What tracking misses.</strong> {d.directDuring} people signed up without any campaign link during the campaign&apos;s
        dates. Some of them saw an ad and came back later (for example, clicked on a phone and signed up on a laptop). If that number jumps
        while the campaign runs, the campaign is doing better than its own numbers say.
      </Card>
    </div>
  );
}
