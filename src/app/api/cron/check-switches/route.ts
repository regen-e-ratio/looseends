import { timingSafeEqual } from "node:crypto";
import { runSwitchCheck } from "@/lib/switch";
import { oauthHousekeeping } from "@/lib/oauth";
import { pruneEvents, record } from "@/lib/log";
import { sendDailyDigest } from "@/lib/alerts";
import { sendRenewalReminders } from "@/lib/renewals";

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
  const started = performance.now();
  const requestId = req.headers.get("x-vercel-id");
  let summary: Awaited<ReturnType<typeof runSwitchCheck>>;
  try {
    summary = await runSwitchCheck();
  } catch (err) {
    await record({ level: "error", source: "cron", name: "cron.failed", error: err, durationMs: performance.now() - started, requestId });
    throw err;
  }
  // Every run is recorded: the back office, the MCP server and the daily digest show the history.
  const message = Object.entries(summary)
    .filter(([, v]) => v !== 0)
    .map(([k, v]) => `${k}: ${v}`)
    .join(", ");
  await record({ level: "info", source: "cron", name: "cron.run", message, durationMs: performance.now() - started, requestId, details: summary, group: false });

  // Upkeep: each step is independent, and a failure is recorded without failing the run.
  const step = async (name: string, fn: () => Promise<unknown>) => {
    try {
      return await fn();
    } catch (err) {
      await record({ level: "error", source: "cron", name: `cron.${name}_failed`, error: err, requestId });
      return null;
    }
  };
  const renewalReminders = await step("renewal_reminders", sendRenewalReminders);
  await step("oauth_housekeeping", oauthHousekeeping);
  const pruned = await step("prune_events", pruneEvents);
  const digest = await step("digest", sendDailyDigest);
  return Response.json({ ...summary, renewalReminders, pruned, digest });
}
