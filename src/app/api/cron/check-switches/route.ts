import { timingSafeEqual } from "node:crypto";
import { runSwitchCheck } from "@/lib/switch";
import { oauthHousekeeping } from "@/lib/oauth";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

function authorized(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const given = Buffer.from(req.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${secret}`);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

// Vercel Cron calls this daily (see vercel.json) with "Authorization: Bearer $CRON_SECRET".
export async function GET(req: Request) {
  if (!authorized(req)) return Response.json({ error: "unauthorized" }, { status: 401 });
  const summary = await runSwitchCheck();
  await oauthHousekeeping().catch((err) => console.error("oauth housekeeping", err));
  console.log("switch check", summary);
  return Response.json(summary);
}
