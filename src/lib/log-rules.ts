// Pure helpers for the event log (src/lib/log.ts): scrubbing, error descriptions and fingerprints. Unit-tested.
import { createHash } from "node:crypto";
import { scrubText } from "./redact";

// ---------- scrubbing ----------

const SENSITIVE_KEY = /token|secret|password|passw|authorization|cookie|api[_-]?key|payload|encrypted|verifier|^code$|email/i;

/** Scrubs a JSON-ish value: sensitive keys dropped, strings scrubbed and shortened, depth and size bounded. */
export function scrubValue(v: unknown, depth = 0): unknown {
  if (v == null || typeof v === "number" || typeof v === "boolean") return v;
  if (typeof v === "string") return clip(scrubText(v), 1000);
  if (v instanceof Date) return v.toISOString();
  if (depth >= 4) return "[…]";
  if (Array.isArray(v)) return v.slice(0, 20).map((x) => scrubValue(x, depth + 1));
  if (typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>).slice(0, 40)) {
      out[k] = SENSITIVE_KEY.test(k) ? "[redacted]" : scrubValue(x, depth + 1);
    }
    return out;
  }
  return String(v);
}

export function clip(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

export function scrubDetails(details: Record<string, unknown> | undefined): Record<string, unknown> | null {
  if (!details || !Object.keys(details).length) return null;
  const clean = scrubValue(details) as Record<string, unknown>;
  const json = JSON.stringify(clean);
  return json.length > 8000 ? { truncated: true, preview: json.slice(0, 8000) } : clean;
}

// ---------- errors and fingerprints ----------

export type ErrorInfo = { message: string; type: string; stack: string | null; digest: string | null; cause?: string };

export function describeError(err: unknown): ErrorInfo {
  if (err instanceof Error) {
    const digest = "digest" in err && typeof err.digest === "string" ? err.digest : null;
    const cause = err.cause instanceof Error ? `${err.cause.name}: ${err.cause.message}` : undefined;
    return { message: err.message || err.name, type: err.name, stack: err.stack ?? null, digest, cause };
  }
  return { message: typeof err === "string" ? err : safeJson(err), type: typeof err, stack: null, digest: null };
}

function safeJson(v: unknown): string {
  try {
    return JSON.stringify(v) ?? String(v);
  } catch {
    return String(v);
  }
}

/** Makes messages that differ only in ids, numbers or quoted values group together. */
export function normalizeMessage(m: string): string {
  return m
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "[id]")
    .replace(/\b[0-9a-f]{8,}\b/gi, "[hex]")
    .replace(/\d+/g, "N")
    .replace(/(["'`])[^"'`]{1,200}\1/g, "$1…$1")
    .slice(0, 300);
}

/**
 * Where the error was thrown, as "function@src/file" for the first frame in our own code (not node_modules or Node
 * itself). Line numbers are left out on purpose, and so are minified file names and one- or two-letter function
 * names: they change with every build, and a group should survive deployments.
 */
export function topFrame(stack: string | null | undefined): string {
  for (const line of (stack ?? "").split("\n").slice(1, 30)) {
    if (/node_modules|node:internal|\(native\)/.test(line)) continue;
    const m = line.match(/^\s*at (?:async )?(.*?) \((.*?)(?::\d+){0,2}\)\s*$/) ?? line.match(/^\s*at ()(.*?)(?::\d+){0,2}\s*$/);
    const name = (m?.[1] ?? line.match(/^\s*([\w$.]+)@/)?.[1] ?? "").replace(/^<anonymous>$/, "");
    const file = m?.[2]?.match(/(?:^|\/)(src\/[^\s:]+)/)?.[1];
    if (file) return `${name || "anonymous"}@${file}`;
    if (name.replace(/^.*\./, "").length > 2) return name;
  }
  return "";
}

/** Source-mapped server paths come out relative to the build folder ("../../../../src/app/…"): shown as src/app/…. */
export const tidyStack = (stack: string) => stack.replace(/(?:\.\.\/)+(src\/)/g, "$1");

export function fingerprintOf(parts: { source: string; name: string; message: string; stack?: string | null }): string {
  const key = [parts.source, parts.name, normalizeMessage(parts.message), topFrame(parts.stack)].join("|");
  return createHash("sha256").update(key).digest("hex").slice(0, 16);
}

