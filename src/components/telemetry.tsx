"use client";

import { useEffect } from "react";
import { useReportWebVitals } from "next/web-vitals";
import { redactUrl } from "@/lib/redact";

/**
 * Sends browser errors and a sample of Web Vitals to /api/telemetry (our own server; see that route). Tokens and
 * ids are removed from URLs before anything leaves the browser. At most 10 reports per page load, each distinct
 * error once.
 */

type ErrorKind = "window" | "promise" | "boundary" | "global-boundary";
type Report =
  | { type: "error"; kind: ErrorKind; message: string; stack?: string; digest?: string; url: string }
  | { type: "vital"; metric: string; value: number; rating: string; navigationType?: string; url: string };

const ENDPOINT = "/api/telemetry";
const MAX_PER_PAGE = 10;
/** Share of page loads that report Web Vitals. */
const VITALS_SAMPLE = 0.5;
const sampled = typeof window !== "undefined" && Math.random() < VITALS_SAMPLE;

let sent = 0;
let queue: Report[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
const seen = new Set<string>();

function here(): string {
  try {
    return redactUrl(location.href);
  } catch {
    return "/";
  }
}

function flush() {
  if (timer) clearTimeout(timer);
  timer = null;
  if (!queue.length) return;
  const body = JSON.stringify({ events: queue });
  queue = [];
  try {
    if (navigator.sendBeacon?.(ENDPOINT, new Blob([body], { type: "application/json" }))) return;
  } catch {
    // fall through
  }
  fetch(ENDPOINT, { method: "POST", body, headers: { "content-type": "application/json" }, keepalive: true }).catch(() => {});
}

function enqueue(r: Report) {
  if (sent >= MAX_PER_PAGE) return;
  sent++;
  queue.push(r);
  timer ??= setTimeout(flush, 1000);
}

/** Reports an error once per page load. Used by the error pages too. */
export function reportError(error: unknown, kind: ErrorKind) {
  const e = error instanceof Error ? error : null;
  const message = (e ? e.message || e.name : typeof error === "string" ? error : "A non-Error value was thrown").slice(0, 1000);
  const key = `${kind}:${message}`;
  if (seen.has(key)) return;
  seen.add(key);
  const digest = e && "digest" in e && typeof e.digest === "string" ? e.digest : undefined;
  enqueue({ type: "error", kind, message, stack: e?.stack?.slice(0, 8000), digest, url: here() });
}

const onVital: Parameters<typeof useReportWebVitals>[0] = (m) => {
  if (!sampled) return;
  enqueue({ type: "vital", metric: m.name, value: m.value, rating: m.rating, navigationType: m.navigationType, url: here() });
};

export function Telemetry() {
  useReportWebVitals(onVital);
  useEffect(() => {
    const onError = (ev: ErrorEvent) => reportError(ev.error ?? ev.message, "window");
    const onRejection = (ev: PromiseRejectionEvent) => reportError(ev.reason, "promise");
    const onHide = () => document.visibilityState === "hidden" && flush();
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onRejection);
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", flush);
    };
  }, []);
  return null;
}
