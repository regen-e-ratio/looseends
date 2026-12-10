import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "@/db";
import { getVariant } from "@/marketing";
import { toTrackValue } from "@/lib/marketing-rules";
import { allow, clientKey } from "@/lib/rate-limit";
import { sameOrigin } from "@/lib/same-origin";

export const dynamic = "force-dynamic";

/**
 * Counts one landing-page view (src/components/marketing/visit-beacon.tsx) in landing_visits: a daily counter per
 * page, design and tracking link. Nothing about the visitor is stored (no cookie, IP address or user id); the
 * hashed IP is only used for the rate limit, which is kept low so one person can't inflate the numbers much.
 */

const v = z.string().max(200).optional();
const Body = z.object({ audience: z.string().max(40), variant: z.string().max(10), source: v, medium: v, campaign: v, content: v });
const BOT = /bot|crawl|spider|slurp|preview|headless|lighthouse|facebookexternalhit|embedly|monitor/i;

/** New combinations of tracking values a day; real campaigns make a handful. */
const NEW_ROWS_PER_DAY = 300;

const empty = (status: number) => new Response(null, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(req: Request) {
  if (!sameOrigin(req)) return empty(403);
  if (BOT.test(req.headers.get("user-agent") ?? "")) return empty(204);
  const raw = await req.text();
  if (raw.length > 2048) return empty(413);
  let b: z.infer<typeof Body>;
  try {
    b = Body.parse(JSON.parse(raw));
  } catch {
    return empty(400);
  }
  const found = getVariant(b.audience, b.variant);
  if (!found || found.variant.id !== b.variant) return empty(400);

  const ip = (await clientKey()) ?? "unknown";
  if (!(await allow(`visit:ip:${ip}`, 20, 3600)) || !(await allow("visit:global", 20000, 86400))) return empty(429);

  const value = (s?: string) => (s ? (toTrackValue(s) ?? "") : "");
  const v = schema.landingVisits;
  const key = { audience: found.audience.slug, variant: found.variant.id, source: value(b.source), medium: value(b.medium), campaign: value(b.campaign), content: value(b.content) };
  const today = sql`(now() at time zone 'UTC')::date`;
  const same = (k: typeof key) =>
    and(eq(v.day, today), eq(v.audience, k.audience), eq(v.variant, k.variant), eq(v.source, k.source), eq(v.medium, k.medium), eq(v.campaign, k.campaign), eq(v.content, k.content));
  const [counted] = await db.update(v).set({ count: sql`${v.count} + 1` }).where(same(key)).returning({ day: v.day });
  if (counted) return empty(204);
  // A new row for each new combination of tracking values, kept for good: made-up values could fill the table, so
  // past a daily number of new combinations the visit is still counted, without its tracking values.
  const tracked = key.source || key.medium || key.campaign || key.content;
  const row = tracked && !(await allow("visit:new_rows", NEW_ROWS_PER_DAY, 86_400)) ? { ...key, source: "", medium: "", campaign: "", content: "" } : key;
  await db
    .insert(v)
    .values({ day: today, ...row, count: 1 })
    .onConflictDoUpdate({
      target: [v.day, v.audience, v.variant, v.source, v.medium, v.campaign, v.content],
      set: { count: sql`${v.count} + 1` },
    });
  return empty(204);
}
