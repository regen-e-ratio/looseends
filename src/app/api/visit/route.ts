import { sql } from "drizzle-orm";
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
  await db
    .insert(schema.landingVisits)
    .values({
      day: sql`(now() at time zone 'UTC')::date`,
      audience: found.audience.slug,
      variant: found.variant.id,
      source: value(b.source),
      medium: value(b.medium),
      campaign: value(b.campaign),
      content: value(b.content),
      count: 1,
    })
    .onConflictDoUpdate({
      target: [schema.landingVisits.day, schema.landingVisits.audience, schema.landingVisits.variant, schema.landingVisits.source, schema.landingVisits.medium, schema.landingVisits.campaign, schema.landingVisits.content],
      set: { count: sql`${schema.landingVisits.count} + 1` },
    });
  return empty(204);
}
