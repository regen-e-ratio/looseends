import { z } from "zod";
import { appUrl } from "@/lib/config";
import { userIdFromCookieHeader } from "@/lib/auth";
import { record, type LogEvent } from "@/lib/log";
import { allow, clientKey } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

/**
 * Receives error reports and Web Vitals from our own pages (src/components/telemetry.tsx). Anyone can post here, so
 * everything is treated as untrusted: same-origin only, small bodies, strict validation, per-IP and site-wide rate
 * limits, extension noise dropped, and the usual scrubbing before anything is stored.
 */

const url = z.string().max(2000);
const ErrorReport = z.object({
  type: z.literal("error"),
  kind: z.enum(["window", "promise", "boundary", "global-boundary"]),
  message: z.string().max(1000),
  stack: z.string().max(8000).optional(),
  digest: z.string().max(100).optional(),
  url,
});
const Vital = z.object({
  type: z.literal("vital"),
  metric: z.enum(["LCP", "INP", "CLS", "FCP", "TTFB"]),
  value: z.number().finite().min(0).max(600_000),
  rating: z.enum(["good", "needs-improvement", "poor"]),
  navigationType: z.string().max(40).optional(),
  url,
});
const Body = z.object({ events: z.array(z.discriminatedUnion("type", [ErrorReport, Vital])).min(1).max(10) });

const MAX_BYTES = 32 * 1024;
const NOISE = /chrome-extension:|moz-extension:|safari-(web-)?extension:|ResizeObserver loop|^Script error\.?$/;

function sameOrigin(req: Request): boolean {
  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin") return false;
  const origin = req.headers.get("origin");
  if (!origin) return true; // older browsers omit it on same-origin beacons
  const host = new URL(req.url).host;
  return origin === new URL(appUrl()).origin || new URL(origin).host === host;
}

const empty = (status: number) => new Response(null, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(req: Request) {
  if (!sameOrigin(req)) return empty(403);
  const raw = await req.text();
  if (raw.length > MAX_BYTES) return empty(413);
  const ip = (await clientKey()) ?? "unknown";
  if (!(await allow(`telemetry:ip:${ip}`, 30, 600)) || !(await allow("telemetry:global", 3000, 3600))) return empty(429);

  let parsed: z.infer<typeof Body>;
  try {
    parsed = Body.parse(JSON.parse(raw));
  } catch {
    return empty(400);
  }

  const userId = await userIdFromCookieHeader(req.headers.get("cookie"));
  const userAgent = (req.headers.get("user-agent") ?? "").slice(0, 200);
  const events: LogEvent[] = [];
  for (const e of parsed.events) {
    const route = e.url;
    if (e.type === "vital") {
      events.push({
        level: "info",
        source: "client",
        name: "web_vital",
        message: `${e.metric} ${e.metric === "CLS" ? e.value.toFixed(3) : `${Math.round(e.value)} ms`} (${e.rating})`,
        route,
        userId,
        durationMs: e.metric === "CLS" ? null : e.value,
        details: { metric: e.metric, value: e.value, rating: e.rating, navigationType: e.navigationType },
      });
      continue;
    }
    if (NOISE.test(e.message) || (e.stack && NOISE.test(e.stack))) continue;
    // In production the browser only gets a generic message for server errors; the digest links to the real one.
    const message = e.digest ? `Error page shown for a server error (digest ${e.digest}): see the request.error event with the same digest` : e.message;
    // Rebuilt as an Error so the stack is scrubbed and fingerprinted like a server error.
    const error = Object.assign(new Error(message), { stack: e.stack ? `Error: ${e.message}\n${e.stack.split("\n").slice(1).join("\n")}` : undefined });
    events.push({
      // An error page for a server error is the visible side of an error already counted on the server.
      level: e.digest ? "warn" : "error",
      source: "client",
      name: e.kind === "promise" ? "client.unhandled_rejection" : e.kind.endsWith("boundary") ? "client.error_page" : "client.error",
      error,
      route,
      userId,
      digest: e.digest ?? null,
      // An error page for a server error already has its group on the server side (same digest): don't open a second.
      group: !e.digest,
      details: { kind: e.kind, userAgent },
    });
  }
  if (events.length) await record(...events.map((e) => ({ ...e, requestId: null })));
  return empty(204);
}
