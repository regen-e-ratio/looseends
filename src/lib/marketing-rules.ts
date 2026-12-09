/**
 * Pure marketing helpers (no database): tracking-link values, money, campaign state and the advice shown next to
 * each ad. The thresholds are the plan's decision rules; change them here and every page and AI tool follows.
 */

/** A utm value we accept and store: lowercase letters, digits, dot, dash, underscore; up to 80 characters. */
export const TRACK_VALUE = /^[a-z0-9][a-z0-9._-]{0,79}$/;

/** Turns typed text into a tracking value ("Reddit B / PF" → "reddit-b-pf"), or null when nothing usable is left. */
export function toTrackValue(input: string): string | null {
  const v = input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^[-._]+|[-._]+$/g, "")
    .slice(0, 80);
  return TRACK_VALUE.test(v) ? v : null;
}

/** Platforms offered in the forms (any other value is allowed too: a newsletter's name, for example). */
export const PLATFORMS = ["reddit", "google", "meta", "linkedin", "x", "newsletter", "podcast"] as const;

export const CURRENCIES = ["USD", "EUR", "GBP"] as const;
export type Currency = (typeof CURRENCIES)[number];

export type LinkParts = { audience: string; variant: string; source: string; campaign: string; content: string; medium?: string };

/** The URL an ad must point to. The landing page forwards these values to sign-up, where they are stored. */
export function trackingLink(base: string, p: LinkParts): string {
  const q = new URLSearchParams({ utm_source: p.source, utm_medium: p.medium ?? "paid", utm_campaign: p.campaign, utm_content: p.content });
  return `${base.replace(/\/$/, "")}/for/${p.audience}/${p.variant}?${q}`;
}

/** "12.50", "12,50", "$1,000" → cents. Null if not a positive amount below 10 million. */
export function parseMoney(input: string): number | null {
  let s = input.trim().replace(/[\s$€£]/g, "");
  // A comma followed by exactly two digits at the end is a decimal comma; other commas separate thousands.
  s = /,\d{2}$/.test(s) ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const cents = Math.round(Number(s) * 100);
  return cents > 0 && cents < 1_000_000_000 ? cents : null;
}

const SYMBOL: Record<string, string> = { USD: "$", EUR: "€", GBP: "£" };

export function formatMoney(cents: number | null | undefined, currency = "USD"): string {
  if (cents === null || cents === undefined) return "—";
  const sym = SYMBOL[currency] ?? `${currency} `;
  const whole = cents % 100 === 0;
  return `${sym}${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 })}`;
}

/** Cost per result in cents, or null when there are no results (or nothing was spent). */
export function costPer(spendCents: number, results: number): number | null {
  return results > 0 && spendCents > 0 ? Math.round(spendCents / results) : null;
}

export function pct(part: number, whole: number): string {
  if (!whole) return "—";
  const p = (part / whole) * 100;
  return `${p >= 10 || p === 0 ? Math.round(p) : p.toFixed(1)}%`;
}

export type CampaignState = "planned" | "running" | "ended";

/** Dates are YYYY-MM-DD; endsOn is inclusive. */
export function campaignState(startsOn: string, endsOn: string | null, today = new Date().toISOString().slice(0, 10)): CampaignState {
  if (today < startsOn) return "planned";
  if (endsOn && today > endsOn) return "ended";
  return "running";
}

export const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
export const isIsoDate = (v: string) => ISO_DATE.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v);

/** The plan's decision rules. */
export const RULES = {
  /** Spent this much with no sign-ups: pause the ad. */
  pauseAfterCents: 4000,
  /** With at least this many visits… */
  minVisits: 150,
  /** …a visit → sign-up rate below this points at the landing page. */
  minSignupRate: 0.02,
  /** With at least this many sign-ups… */
  minSignups: 5,
  /** …fewer than this share activating points at the audience. */
  minActivationRate: 1 / 3,
} as const;

export type Results = { spendCents: number; visits: number; signups: number; activated: number };
export type Advice = { tone: "green" | "amber" | "red" | "neutral"; text: string };

/** What to do about one ad (or platform), from its numbers so far. */
export function advise(r: Results, currency = "USD"): Advice {
  if (r.spendCents >= RULES.pauseAfterCents && r.signups === 0)
    return { tone: "red", text: `Pause: ${formatMoney(r.spendCents, currency)} spent, no sign-ups.` };
  if (r.visits >= RULES.minVisits && r.signups / r.visits < RULES.minSignupRate)
    return { tone: "amber", text: `Visitors don't sign up (${pct(r.signups, r.visits)}): try another landing design.` };
  if (r.signups >= RULES.minSignups && r.activated / r.signups < RULES.minActivationRate)
    return { tone: "amber", text: `Few sign-ups activate (${pct(r.activated, r.signups)}): tighten the targeting.` };
  if (r.activated > 0 && r.spendCents > 0) return { tone: "green", text: `${formatMoney(costPer(r.spendCents, r.activated), currency)} per activated user.` };
  if (r.visits < 30 && r.spendCents < 1500) return { tone: "neutral", text: "Too early to tell." };
  return { tone: "neutral", text: "Keep running; check again in a few days." };
}

/** A suggested utm_content for a new ad: platform-design-extra, e.g. "reddit-b-personalfinance". */
export function suggestContent(source: string, variant: string, extra = ""): string {
  return toTrackValue([source, variant, extra].filter(Boolean).join("-")) ?? "";
}

/** utm_campaign suggestion: YYYY-MM-audience-purpose. */
export function suggestCampaignKey(audience: string, purpose: string, today = new Date()): string {
  return toTrackValue(`${today.toISOString().slice(0, 7)}-${audience}-${purpose}`) ?? "";
}
