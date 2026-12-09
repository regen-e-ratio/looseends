"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { audit, requireAdmin } from "@/lib/admin";
import { CURRENCIES, isIsoDate, parseMoney, toTrackValue } from "@/lib/marketing-rules";
import { getAudience } from "@/marketing";
import type { AdminFormState } from "./admin";

/** Campaigns, ads and spend (back office → Marketing). Every change is in the audit log. */

const { campaigns, campaignAds, campaignSpend } = schema;
const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const page = (id: string) => `/admin/marketing/${id}`;
const done = () => {
  revalidatePath("/admin/marketing", "layout");
  revalidatePath("/admin");
};

function campaignFields(f: FormData): { error: string } | { values: Omit<typeof campaigns.$inferInsert, "createdBy"> } {
  const name = str(f, "name");
  const utmCampaign = toTrackValue(str(f, "utmCampaign"));
  const audience = str(f, "audience");
  const startsOn = str(f, "startsOn");
  const endsOn = str(f, "endsOn");
  const budget = str(f, "budget");
  const currency = str(f, "currency") || "USD";
  if (!name) return { error: "Give the campaign a name." };
  if (!utmCampaign) return { error: "The tracking name (utm_campaign) needs letters or digits, e.g. 2026-12-investors-test." };
  if (!getAudience(audience)) return { error: "Choose the landing page the ads point to." };
  if (!isIsoDate(startsOn)) return { error: "Give a start date." };
  if (endsOn && !isIsoDate(endsOn)) return { error: "The end date isn't a valid date." };
  if (endsOn && endsOn < startsOn) return { error: "The end date is before the start date." };
  const budgetCents = budget ? parseMoney(budget) : 0;
  if (budgetCents === null) return { error: "The budget should be an amount like 1000 or 1000.00." };
  if (!(CURRENCIES as readonly string[]).includes(currency)) return { error: "Unknown currency." };
  return { values: { name: name.slice(0, 120), utmCampaign, audience, startsOn, endsOn: endsOn || null, budgetCents, currency, notes: str(f, "notes").slice(0, 4000) || null } };
}

const taken = async (key: string, except?: string) => {
  const c = await db.query.campaigns.findFirst({ where: eq(campaigns.utmCampaign, key) });
  return c && c.id !== except;
};

export async function createCampaignAction(_: AdminFormState, f: FormData): Promise<AdminFormState> {
  const admin = await requireAdmin();
  const r = campaignFields(f);
  if ("error" in r) return r;
  if (await taken(r.values.utmCampaign)) return { error: `Another campaign already uses "${r.values.utmCampaign}". Pick a different tracking name.` };
  const [c] = await db.insert(campaigns).values({ ...r.values, createdBy: admin.email }).returning();
  await audit(admin, "marketing.create_campaign", null, { id: c.id, name: c.name, utmCampaign: c.utmCampaign });
  done();
  redirect(`${page(c.id)}?created=1`);
}

export async function updateCampaignAction(_: AdminFormState, f: FormData): Promise<AdminFormState> {
  const admin = await requireAdmin();
  const id = str(f, "id");
  const before = await db.query.campaigns.findFirst({ where: eq(campaigns.id, id) });
  if (!before) return { error: "That campaign no longer exists." };
  const r = campaignFields(f);
  if ("error" in r) return r;
  if (await taken(r.values.utmCampaign, id)) return { error: `Another campaign already uses "${r.values.utmCampaign}".` };
  await db.update(campaigns).set(r.values).where(eq(campaigns.id, id));
  const changed = Object.fromEntries(
    Object.entries(r.values)
      .filter(([k, v]) => before[k as keyof typeof before] !== v)
      .map(([k, v]) => [k, { from: before[k as keyof typeof before], to: v }]),
  );
  await audit(admin, "marketing.update_campaign", null, { id, name: before.name, changes: changed });
  done();
  redirect(`${page(id)}?saved=1`);
}

export async function deleteCampaignAction(f: FormData) {
  const admin = await requireAdmin();
  const id = str(f, "id");
  const [c] = await db.delete(campaigns).where(eq(campaigns.id, id)).returning();
  if (c) await audit(admin, "marketing.delete_campaign", null, { id, name: c.name, utmCampaign: c.utmCampaign });
  done();
  redirect("/admin/marketing?deleted=1");
}

export async function addAdAction(_: AdminFormState, f: FormData): Promise<AdminFormState> {
  const admin = await requireAdmin();
  const campaignId = str(f, "campaignId");
  const c = await db.query.campaigns.findFirst({ where: eq(campaigns.id, campaignId) });
  if (!c) return { error: "That campaign no longer exists." };
  const source = toTrackValue(str(f, "source"));
  const variant = str(f, "variant");
  const content = toTrackValue(str(f, "content"));
  if (!source) return { error: "Choose or type the platform (utm_source), e.g. reddit." };
  if (!getAudience(c.audience)?.variants.some((v) => v.id === variant)) return { error: "Choose a landing page design." };
  if (!content) return { error: "Give the ad a name for its link (utm_content), e.g. reddit-b-personalfinance." };
  const exists = await db.query.campaignAds.findFirst({ where: and(eq(campaignAds.campaignId, c.id), eq(campaignAds.content, content)) });
  if (exists) return { error: `This campaign already has an ad called "${content}": each ad needs its own name.` };
  await db.insert(campaignAds).values({ campaignId: c.id, source, variant, content, label: str(f, "label").slice(0, 300) || null });
  await audit(admin, "marketing.add_ad", null, { campaign: c.utmCampaign, source, variant, content });
  done();
  return { ok: `Added "${content}". Copy its link from the table above into the ad.` };
}

export async function adOpAction(f: FormData) {
  const admin = await requireAdmin();
  const ad = await db.query.campaignAds.findFirst({ where: eq(campaignAds.id, str(f, "adId")) });
  if (!ad) redirect("/admin/marketing");
  const op = str(f, "op");
  if (op === "pause" || op === "resume") {
    await db.update(campaignAds).set({ paused: op === "pause" }).where(eq(campaignAds.id, ad.id));
  } else if (op === "delete") {
    await db.delete(campaignAds).where(eq(campaignAds.id, ad.id));
  } else {
    throw new Error("bad request");
  }
  await audit(admin, `marketing.${op}_ad`, null, { campaignId: ad.campaignId, content: ad.content });
  done();
  redirect(page(ad.campaignId));
}

export async function addSpendAction(_: AdminFormState, f: FormData): Promise<AdminFormState> {
  const admin = await requireAdmin();
  const c = await db.query.campaigns.findFirst({ where: eq(campaigns.id, str(f, "campaignId")) });
  if (!c) return { error: "That campaign no longer exists." };
  const target = str(f, "target"); // "ad:<id>" or "source:<platform>"
  let adId: string | null = null;
  let source: string | null = null;
  if (target.startsWith("ad:")) {
    const ad = await db.query.campaignAds.findFirst({ where: and(eq(campaignAds.id, target.slice(3)), eq(campaignAds.campaignId, c.id)) });
    if (ad) ({ id: adId, source } = ad);
  } else if (target.startsWith("source:")) {
    source = toTrackValue(target.slice(7));
  }
  if (!source) return { error: "Choose which ad (or platform) the money was spent on." };
  const amountCents = parseMoney(str(f, "amount"));
  if (amountCents === null) return { error: "Enter the amount spent, e.g. 42.50." };
  const spentOn = str(f, "spentOn");
  if (!isIsoDate(spentOn)) return { error: "Give the last day the amount covers." };
  await db.insert(campaignSpend).values({ campaignId: c.id, adId, source, spentOn, amountCents, note: str(f, "note").slice(0, 300) || null, createdBy: admin.email });
  await audit(admin, "marketing.add_spend", null, { campaign: c.utmCampaign, source, adId, spentOn, amountCents });
  done();
  return { ok: "Spend saved. The costs below are updated." };
}

export async function deleteSpendAction(f: FormData) {
  const admin = await requireAdmin();
  const [s] = await db.delete(campaignSpend).where(eq(campaignSpend.id, str(f, "spendId"))).returning();
  if (!s) redirect("/admin/marketing");
  await audit(admin, "marketing.delete_spend", null, { campaignId: s.campaignId, source: s.source, spentOn: s.spentOn, amountCents: s.amountCents });
  done();
  redirect(page(s.campaignId));
}
