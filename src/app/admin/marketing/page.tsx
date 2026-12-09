import Link from "next/link";
import { landingVisitTotals, listCampaigns, unknownCampaignKeys } from "@/lib/marketing";
import { formatMoney, pct } from "@/lib/marketing-rules";
import { Alert, Card, LinkButton, PageHeader } from "@/components/ui";
import { DataTable, Td } from "@/components/admin/table";
import { AdviceText, StateBadge } from "@/components/admin/marketing";
import { requireAdmin } from "@/lib/admin";

export const dynamic = "force-dynamic";

export default async function AdminMarketing({ searchParams }: PageProps<"/admin/marketing">) {
  await requireAdmin();
  const deleted = (await searchParams).deleted;
  const [list, unknown, visits] = await Promise.all([listCampaigns(), unknownCampaignKeys(), landingVisitTotals(30)]);
  return (
    <div className="space-y-6">
      <PageHeader
        title="Marketing"
        description="Ad campaigns: what was spent, and who it brought in, from the visit to the payment."
        actions={
          <>
            <LinkButton href="/admin/marketing/guide" variant="secondary">
              How to run a campaign
            </LinkButton>
            <LinkButton href="/admin/marketing/new">New campaign</LinkButton>
          </>
        }
      />
      {deleted && <Alert tone="success">Campaign deleted. Its visits and sign-ups are still counted under its tracking name.</Alert>}

      {!list.length && (
        <Card className="space-y-2">
          <h2 className="font-semibold">No campaigns yet</h2>
          <p className="text-sm text-stone-600">
            Start with the <Link href="/admin/marketing/guide" className="font-medium text-teal-700 hover:underline">step-by-step guide</Link>: it takes
            you from choosing a budget to reading the results. Register the campaign here before the first ad goes live, so every ad gets a
            tracking link.
          </p>
        </Card>
      )}

      {list.length > 0 && (
        <DataTable head={["Campaign", "Status", "Dates", "Spent / budget", "Visits", "Sign-ups", "Visit → sign-up", "Activated", "Subscribed", "Per activated", "Overall"]}>
          {list.map((c) => (
            <tr key={c.campaign.id}>
              <Td>
                <Link href={`/admin/marketing/${c.campaign.id}`} className="font-medium text-teal-700 hover:underline">
                  {c.campaign.name}
                </Link>
                <div className="font-mono text-xs text-stone-500">{c.campaign.utmCampaign}</div>
              </Td>
              <Td>
                <StateBadge state={c.state} />
              </Td>
              <Td className="whitespace-nowrap text-xs">
                {c.campaign.startsOn} → {c.campaign.endsOn ?? "open"}
              </Td>
              <Td className="whitespace-nowrap">
                {formatMoney(c.spendCents, c.campaign.currency)} / {formatMoney(c.campaign.budgetCents, c.campaign.currency)}
              </Td>
              <Td>{c.visits}</Td>
              <Td className="font-semibold">{c.signups}</Td>
              <Td>{pct(c.signups, c.visits)}</Td>
              <Td className="font-semibold">{c.activated}</Td>
              <Td>{c.subscribed}</Td>
              <Td className="font-semibold">{formatMoney(c.costPerActivated, c.campaign.currency)}</Td>
              <Td className="min-w-48">
                <AdviceText advice={c.advice} />
              </Td>
            </tr>
          ))}
        </DataTable>
      )}

      {unknown.length > 0 && (
        <Card className="space-y-3">
          <h2 className="font-semibold">Links with an unregistered campaign name</h2>
          <p className="text-sm text-stone-600">
            Visits or sign-ups arrived with these utm_campaign values, which match no campaign here (last 60 days). Usually a typo in an ad
            link, or a campaign that wasn&apos;t registered: register it with exactly this tracking name and its results appear.
          </p>
          <DataTable head={["utm_campaign", "Visits", "Sign-ups"]}>
            {unknown.map((u) => (
              <tr key={u.key}>
                <Td mono>{u.key}</Td>
                <Td>{u.visits}</Td>
                <Td>{u.signups}</Td>
              </tr>
            ))}
          </DataTable>
        </Card>
      )}

      <Card className="space-y-3">
        <h2 className="font-semibold">Landing page visits, last 30 days</h2>
        <p className="text-sm text-stone-600">
          Every view of an ad page (<code className="font-mono">/for/…</code>), counted anonymously: once per browser tab, without cookies.
          &quot;From campaigns&quot; is the part that arrived with a utm_campaign in the link.
        </p>
        <DataTable head={["Page", "Design", "Visits", "From campaigns"]} empty={!visits.length}>
          {visits.map((v) => (
            <tr key={`${v.audience}/${v.variant}`}>
              <Td mono>
                <Link href={`/for/${v.audience}/${v.variant}`} className="text-teal-700 hover:underline" target="_blank">
                  /for/{v.audience}/{v.variant}
                </Link>
              </Td>
              <Td>{v.variant.toUpperCase()}</Td>
              <Td>{v.visits}</Td>
              <Td>{v.fromCampaigns ?? 0}</Td>
            </tr>
          ))}
        </DataTable>
      </Card>
    </div>
  );
}
