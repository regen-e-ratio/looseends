import Link from "next/link";
import { notFound } from "next/navigation";
import { deleteCampaignAction, updateCampaignAction } from "@/app/actions/marketing";
import { AUDIENCES } from "@/marketing";
import { isUuid } from "@/lib/admin-queries";
import { findCampaign } from "@/lib/marketing";
import { Card, PageHeader } from "@/components/ui";
import { CampaignForm } from "@/components/admin/marketing-forms";
import { OpButton } from "@/components/admin/op-button";
import { requireAdmin } from "@/lib/admin";

export const dynamic = "force-dynamic";

export default async function EditCampaign({ params }: PageProps<"/admin/marketing/[id]/edit">) {
  await requireAdmin();
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const c = await findCampaign(id);
  if (!c) notFound();
  return (
    <div className="space-y-6">
      <Link href={`/admin/marketing/${c.id}`} className="text-sm text-stone-500 hover:underline">
        ← {c.name}
      </Link>
      <PageHeader title="Edit campaign" />
      <Card>
        <CampaignForm
          action={updateCampaignAction}
          submit="Save"
          audiences={AUDIENCES.map((a) => ({ slug: a.slug, name: a.name }))}
          values={{
            id: c.id,
            name: c.name,
            utmCampaign: c.utmCampaign,
            audience: c.audience,
            startsOn: c.startsOn,
            endsOn: c.endsOn ?? "",
            budget: c.budgetCents ? (c.budgetCents / 100).toFixed(2) : "",
            currency: c.currency,
            notes: c.notes ?? "",
          }}
        />
      </Card>
      <Card className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-stone-600">Deleting removes the campaign, its ads and its spend. Visits and sign-ups stay in the data.</p>
        <OpButton action={deleteCampaignAction} fields={{ id: c.id }} variant="danger" confirm={`Delete "${c.name}" with its ads and spend?`}>
          Delete campaign
        </OpButton>
      </Card>
    </div>
  );
}
