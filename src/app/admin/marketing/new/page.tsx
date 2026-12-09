import Link from "next/link";
import { createCampaignAction } from "@/app/actions/marketing";
import { AUDIENCES } from "@/marketing";
import { suggestCampaignKey } from "@/lib/marketing-rules";
import { Card, PageHeader } from "@/components/ui";
import { CampaignForm } from "@/components/admin/marketing-forms";
import { requireAdmin } from "@/lib/admin";

export const dynamic = "force-dynamic";

export default async function NewCampaign() {
  await requireAdmin();
  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  const in28 = new Date(now.getTime() + 27 * 86_400_000).toISOString().slice(0, 10);
  return (
    <div className="space-y-6">
      <Link href="/admin/marketing" className="text-sm text-stone-500 hover:underline">
        ← Marketing
      </Link>
      <PageHeader
        title="New campaign"
        description={
          <>
            Register the campaign before the ads go live. Next you add one ad per placement and copy each ad&apos;s tracking link. Not sure?
            Read <Link href="/admin/marketing/guide" className="font-medium text-teal-700 hover:underline">How to run a campaign</Link>.
          </>
        }
      />
      <Card>
        <CampaignForm
          action={createCampaignAction}
          submit="Create campaign"
          audiences={AUDIENCES.map((a) => ({ slug: a.slug, name: a.name }))}
          values={{ name: "", utmCampaign: suggestCampaignKey("investors", "test"), audience: "investors", startsOn: today, endsOn: in28, budget: "", currency: "USD", notes: "" }}
        />
      </Card>
    </div>
  );
}
