import "server-only";
import { and, asc, desc, eq, gte, isNull, lte, sql, type SQL } from "drizzle-orm";
import { db, schema } from "@/db";
import { outer, QueryInputError, isUuid } from "./admin-queries";
import { advise, campaignState, costPer, type Advice } from "./marketing-rules";

/**
 * Campaign results, shared by the Marketing pages, the daily digest and the MCP tools. A sign-up belongs to a
 * campaign when the link that brought them carried its utm_campaign (users.signupCampaign); visits are the
 * anonymous daily counts in landing_visits. Nothing here writes.
 */

const { users, items, recipients, campaigns, campaignAds, campaignSpend, landingVisits } = schema;

/** A value from the stored query string, e.g. utm("campaign") → the user's utm_campaign. */
// The pattern is inlined (fixed keys only) so the same expression can be selected and grouped by.
const utm = (key: "source" | "campaign" | "content") =>
  sql<string>`coalesce(substring(${users.signupCampaign} from ${sql.raw(`'(?:^|&)utm_${key}=([^&]*)'`)}), '')`;
const hasItem = sql`exists (select 1 from ${items} where ${items.userId} = ${outer("users", "id")})`;
const hasContact = sql`exists (select 1 from ${recipients} where ${recipients.userId} = ${outer("users", "id")})`;

export type Funnel = { signups: number; finishedSetup: number; activated: number; subscribed: number };
const funnelCols = {
  signups: sql<number>`count(*)::int`,
  finishedSetup: sql<number>`count(*) filter (where ${users.onboardedAt} is not null)::int`,
  activated: sql<number>`count(*) filter (where ${hasItem} and ${hasContact})::int`,
  subscribed: sql<number>`count(*) filter (where ${users.billingStatus} <> 'none')::int`,
};
const zero = (): Funnel => ({ signups: 0, finishedSetup: 0, activated: 0, subscribed: 0 });

async function signupsBy(where: SQL, key: SQL<string>) {
  const rows = await db
    .select({ key, ...funnelCols })
    .from(users)
    .where(where)
    .groupBy(key);
  return new Map(rows.map(({ key, ...f }) => [key, f as Funnel]));
}

async function visitsBy(where: SQL | undefined, key: SQL<string>) {
  const rows = await db
    .select({ key, n: sql<number>`sum(${landingVisits.count})::int` })
    .from(landingVisits)
    .where(where)
    .groupBy(key);
  return new Map(rows.map((r) => [r.key, r.n]));
}

async function spendBy(where: SQL, key: SQL<string>) {
  const rows = await db
    .select({ key, cents: sql<number>`sum(${campaignSpend.amountCents})::int` })
    .from(campaignSpend)
    .where(where)
    .groupBy(key);
  return new Map(rows.map((r) => [r.key, r.cents]));
}

export type ResultRow = Funnel & { key: string; visits: number; spendCents: number; costPerSignup: number | null; costPerActivated: number | null; advice: Advice };

function row(key: string, visits: number, spendCents: number, f: Funnel, currency: string): ResultRow {
  return {
    key,
    visits,
    spendCents,
    ...f,
    costPerSignup: costPer(spendCents, f.signups),
    costPerActivated: costPer(spendCents, f.activated),
    advice: advise({ spendCents, visits, signups: f.signups, activated: f.activated }, currency),
  };
}

function rows(keys: Iterable<string>, visits: Map<string, number>, spend: Map<string, number>, signups: Map<string, Funnel>, currency: string) {
  return [...new Set(keys)].map((k) => row(k, visits.get(k) ?? 0, spend.get(k) ?? 0, signups.get(k) ?? zero(), currency));
}

// ---------- campaign list ----------

export async function listCampaigns() {
  const list = await db.select().from(campaigns).orderBy(desc(campaigns.startsOn), desc(campaigns.createdAt));
  const keys = list.map((c) => c.utmCampaign);
  if (!keys.length) return [];
  const inKeys = (col: SQL | typeof landingVisits.campaign) => sql`${col} in (${sql.join(keys.map((k) => sql`${k}`), sql`, `)})`;
  const [visits, signups, spend] = await Promise.all([
    visitsBy(inKeys(landingVisits.campaign), sql<string>`${landingVisits.campaign}`),
    signupsBy(inKeys(utm("campaign")), utm("campaign")),
    spendBy(sql`true`, sql<string>`${campaignSpend.campaignId}::text`),
  ]);
  return list.map((c) => ({
    campaign: c,
    state: campaignState(c.startsOn, c.endsOn),
    ...row(c.utmCampaign, visits.get(c.utmCampaign) ?? 0, spend.get(c.id) ?? 0, signups.get(c.utmCampaign) ?? zero(), c.currency),
  }));
}

// ---------- one campaign ----------

export async function findCampaign(idOrKey: string) {
  const v = idOrKey.trim();
  if (!v) throw new QueryInputError("Give a campaign id or its utm_campaign value.");
  return db.query.campaigns.findFirst({ where: isUuid(v) ? eq(campaigns.id, v.toLowerCase()) : eq(campaigns.utmCampaign, v.toLowerCase()) });
}

export async function campaignDetail(id: string) {
  const c = await findCampaign(id);
  if (!c) return null;
  const key = c.utmCampaign;
  const cur = c.currency;
  const [ads, spend] = await Promise.all([
    db.select().from(campaignAds).where(eq(campaignAds.campaignId, c.id)).orderBy(asc(campaignAds.createdAt)),
    db.select().from(campaignSpend).where(eq(campaignSpend.campaignId, c.id)).orderBy(desc(campaignSpend.spentOn), desc(campaignSpend.createdAt)),
  ]);
  const inCampaign = eq(landingVisits.campaign, key);
  const signedUp = sql`${utm("campaign")} = ${key}`;
  const mine = eq(campaignSpend.campaignId, c.id);

  const [vContent, vSource, vVariant, sContent, sSource, spContent, spSource, total, vDay, sDay, spDay] = await Promise.all([
    visitsBy(inCampaign, sql<string>`${landingVisits.content}`),
    visitsBy(inCampaign, sql<string>`${landingVisits.source}`),
    visitsBy(inCampaign, sql<string>`${landingVisits.variant}`),
    signupsBy(signedUp, utm("content")),
    signupsBy(signedUp, utm("source")),
    spendBy(mine, sql<string>`coalesce((select ${campaignAds.content} from ${campaignAds} where ${campaignAds.id} = ${outer("campaign_spend", "ad_id")}), '')`),
    spendBy(mine, sql<string>`${campaignSpend.source}`),
    db.select(funnelCols).from(users).where(signedUp),
    visitsBy(inCampaign, sql<string>`${landingVisits.day}::text`),
    signupsBy(signedUp, sql<string>`(${users.createdAt} at time zone 'UTC')::date::text`),
    spendBy(mine, sql<string>`${campaignSpend.spentOn}::text`),
  ]);

  // Per ad: registered ads first, then any utm_content seen in links but not registered (a typo, or an old link).
  const adKeys = ads.map((a) => a.content);
  const strays = [...new Set([...vContent.keys(), ...sContent.keys()])].filter((k) => !adKeys.includes(k));
  const byAd = rows([...adKeys, ...strays], vContent, spContent, sContent, cur).map((r) => ({ ...r, ad: ads.find((a) => a.content === r.key) ?? null }));
  const unassignedSpend = spContent.get("") ?? 0;

  const sources = [...new Set([...ads.map((a) => a.source), ...vSource.keys(), ...sSource.keys(), ...spSource.keys()])];
  const bySource = rows(sources, vSource, spSource, sSource, cur);

  // Per landing design: visits are counted per design; sign-ups and spend through the ad that links to it.
  const variants = [...new Set([...ads.map((a) => a.variant), ...vVariant.keys()])].sort();
  const byVariant = variants.map((v) => {
    const its = byAd.filter((r) => r.ad?.variant === v);
    const f = its.reduce((acc, r) => ({ signups: acc.signups + r.signups, finishedSetup: acc.finishedSetup + r.finishedSetup, activated: acc.activated + r.activated, subscribed: acc.subscribed + r.subscribed }), zero());
    return row(v, vVariant.get(v) ?? 0, its.reduce((s, r) => s + r.spendCents, 0), f, cur);
  });

  const days = [...new Set([...vDay.keys(), ...sDay.keys(), ...spDay.keys()])].sort().reverse();
  const daily = days.map((d) => ({ day: d, visits: vDay.get(d) ?? 0, signups: sDay.get(d)?.signups ?? 0, spendCents: spDay.get(d) ?? 0 }));

  const visits = [...vContent.values()].reduce((a, b) => a + b, 0);
  const spendCents = spend.reduce((a, s) => a + s.amountCents, 0);
  const totals = row(key, visits, spendCents, (total[0] as Funnel | undefined) ?? zero(), cur);

  // Sign-ups with no campaign during the campaign's dates: people who saw an ad but signed up later on another device
  // (or found the site some other way). A rough upper bound of what the tracking misses.
  const until = c.endsOn ? sql`(${c.endsOn}::date + 1)` : sql`now()`;
  const [direct] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(users)
    .where(and(isNull(users.signupCampaign), gte(users.createdAt, sql`${c.startsOn}::date`), lte(users.createdAt, until)));

  return { campaign: c, state: campaignState(c.startsOn, c.endsOn), ads, spend, totals, byAd, bySource, byVariant, daily, unassignedSpend, directDuring: direct.n };
}

export type CampaignDetail = NonNullable<Awaited<ReturnType<typeof campaignDetail>>>;

// ---------- across campaigns ----------

/** Tracking values seen in visits or sign-ups (last `days`) that match no registered campaign: typos, or unregistered campaigns. */
export async function unknownCampaignKeys(days = 60) {
  const registered = sql`(select ${campaigns.utmCampaign} from ${campaigns})`;
  const [v, s] = await Promise.all([
    visitsBy(and(sql`${landingVisits.campaign} <> ''`, sql`${landingVisits.campaign} not in ${registered}`, gte(landingVisits.day, sql`(now() - make_interval(days => ${days}))::date`)), sql<string>`${landingVisits.campaign}`),
    signupsBy(and(sql`${utm("campaign")} <> ''`, sql`${utm("campaign")} not in ${registered}`, gte(users.createdAt, sql`now() - make_interval(days => ${days})`))!, utm("campaign")),
  ]);
  return [...new Set([...v.keys(), ...s.keys()])].map((k) => ({ key: k, visits: v.get(k) ?? 0, signups: s.get(k)?.signups ?? 0 }));
}

/** Landing-page visits of the last `days`, per page and design, with and without a campaign. */
export async function landingVisitTotals(days = 30) {
  return db
    .select({
      audience: landingVisits.audience,
      variant: landingVisits.variant,
      visits: sql<number>`sum(${landingVisits.count})::int`,
      fromCampaigns: sql<number>`(sum(${landingVisits.count}) filter (where ${landingVisits.campaign} <> ''))::int`,
    })
    .from(landingVisits)
    .where(gte(landingVisits.day, sql`(now() - make_interval(days => ${days}))::date`))
    .groupBy(landingVisits.audience, landingVisits.variant)
    .orderBy(landingVisits.audience, landingVisits.variant);
}

/**
 * Marketing in one line for the overview and the daily digest: spend entered for days in the window, and sign-ups
 * that came through campaign links in it.
 */
export async function marketingSummary(sinceDays: number) {
  const since = sql`(now() - make_interval(days => ${sinceDays}))`;
  const [[sp], [su], [v], running] = await Promise.all([
    db.select({ cents: sql<number>`coalesce(sum(${campaignSpend.amountCents}), 0)::int` }).from(campaignSpend).where(gte(campaignSpend.spentOn, sql`${since}::date`)),
    db
      .select(funnelCols)
      .from(users)
      .where(and(sql`${utm("campaign")} <> ''`, gte(users.createdAt, since))),
    db.select({ n: sql<number>`coalesce(sum(${landingVisits.count}), 0)::int` }).from(landingVisits).where(and(sql`${landingVisits.campaign} <> ''`, gte(landingVisits.day, sql`${since}::date`))),
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(campaigns)
      .where(and(lte(campaigns.startsOn, sql`current_date`), sql`(${campaigns.endsOn} is null or ${campaigns.endsOn} >= current_date)`)),
  ]);
  return { running: running[0].n, spendCents: sp.cents, visits: v.n, ...(su as Funnel), costPerActivated: costPer(sp.cents, su.activated) };
}
