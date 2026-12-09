import { appUrl } from "./config";

/** A browser request sent by our own pages (beacons to /api/telemetry and /api/visit). */
export function sameOrigin(req: Request): boolean {
  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin") return false;
  const origin = req.headers.get("origin");
  if (!origin) return true; // older browsers omit it on same-origin beacons
  const host = new URL(req.url).host;
  return origin === new URL(appUrl()).origin || new URL(origin).host === host;
}
