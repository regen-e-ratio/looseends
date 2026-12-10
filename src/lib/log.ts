import "server-only";
import { after } from "next/server";
import { headers } from "next/headers";
import { and, eq, inArray, isNull, lt, ne, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import type { EventLevel, EventSource } from "@/db/schema";
import { redactPath, scrubText } from "./redact";
import { clip, describeError, fingerprintOf, scrubDetails, tidyStack } from "./log-rules";
import { DAY_SECONDS, KEYS, budgets, crossing } from "./budget-rules";

export { describeError, fingerprintOf, normalizeMessage, scrubValue, topFrame } from "./log-rules";

/**
 * Our own small observability store. Every event goes to the console (Vercel's runtime logs, as before) and to the
 * app_events table, which the back office (/admin/logs, /admin/errors) and the MCP server read. Errors are grouped by
 * fingerprint in error_groups; a new or returning error emails the admins (at most once an hour, see alerts.ts).
 *
 * Logging never throws and never slows a response down: writes start immediately and `after()` keeps the function
 * alive until they finish. Everything is scrubbed first (no emails, tokens, secret links or request bodies).
 */

export type LogEvent = {
  level: EventLevel;
  source: EventSource;
  /** Dotted name, e.g. cron.run, email.failed. */
  name: string;
  message?: string | null;
  /** A thrown value: its message, type and stack are recorded. */
  error?: unknown;
  userId?: string | null;
  route?: string | null;
  method?: string | null;
  status?: number | null;
  durationMs?: number | null;
  requestId?: string | null;
  digest?: string | null;
  details?: Record<string, unknown>;
  /** Group this event in error_groups (default: errors only). */
  group?: boolean;
  /** Grouping key, when the caller knows better than the default (message + top stack frame). */
  fingerprint?: string | null;
};

const RETENTION_DAYS = { other: 14, error: 90 } as const;
/** Hard cap on stored events, whatever the retention (Neon's free storage is small). */
const MAX_EVENTS = 200_000;

export function release(): string {
  return process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) ?? (process.env.NODE_ENV === "production" ? "local" : "dev");
}

// ---------- writing ----------

type Row = typeof schema.appEvents.$inferInsert;

/** Vercel's request id for the current request, when there is one (never throws). */
async function currentRequestId(): Promise<string | null> {
  try {
    return (await headers()).get("x-vercel-id");
  } catch {
    return null;
  }
}

function toRow(e: LogEvent, requestId: string | null): { row: Row; group: boolean } {
  const err = e.error !== undefined ? describeError(e.error) : null;
  const message = clip(scrubText(e.message ?? err?.message ?? ""), 2000) || null;
  const stack = err?.stack ? clip(scrubText(tidyStack(err.stack)), 4000) : null;
  const details = scrubDetails({
    ...e.details,
    ...(err ? { errorType: err.type, ...(err.cause ? { cause: err.cause } : {}), ...(stack ? { stack } : {}) } : {}),
  });
  const group = e.group ?? e.level === "error";
  const fingerprint = e.fingerprint ?? (group ? fingerprintOf({ source: e.source, name: e.name, message: message ?? "", stack }) : null);
  return {
    group,
    row: {
      level: e.level,
      source: e.source,
      name: e.name.slice(0, 100),
      message,
      fingerprint,
      requestId: e.requestId ?? requestId,
      digest: e.digest ?? err?.digest ?? null,
      userId: e.userId ?? null,
      route: e.route ? clip(redactPath(e.route), 300) : null,
      method: e.method ?? null,
      status: e.status ?? null,
      durationMs: e.durationMs != null ? Math.round(e.durationMs) : null,
      release: release(),
      details,
    },
  };
}

function toConsole(row: Row) {
  const line = JSON.stringify({
    level: row.level,
    source: row.source,
    event: row.name,
    message: row.message,
    requestId: row.requestId,
    route: row.route,
    status: row.status,
    durationMs: row.durationMs,
  });
  if (row.level === "error") console.error(line);
  else if (row.level === "warn") console.warn(line);
  else console.log(line);
}

/**
 * Applies the event log's daily budget (budget-rules.ts), so a flood of bad links or reports can't fill the database:
 * past it, only the daily job's own records are kept (everything still goes to the console, i.e. Vercel's logs).
 */
async function withinBudget(rows: { row: Row; group: boolean }[]): Promise<{ row: Row; group: boolean }[]> {
  const { hit } = await import("./rate-limit");
  const limit = budgets().eventsPerDay;
  const total = await hit(KEYS.events, DAY_SECONDS, rows.length);
  const before = total - rows.length;
  if (crossing(total, limit, rows.length)) {
    const { watch } = await import("./budget");
    await watch("events", "Event log rows", total, limit, { by: rows.length });
  }
  if (total <= limit) return rows;
  const fits = Math.max(0, limit - before);
  const cron = rows.slice(fits).filter((r) => r.row.source === "cron");
  if (before > limit) return cron;
  // The first batch refused anything: keep what fits, and leave a marker saying why the log goes quiet.
  const marker = toRow(
    {
      level: "warn",
      source: "server",
      name: "events.capped",
      message: `The event log reached today's limit of ${limit} rows. Until midnight UTC, only the daily job's records are kept; everything still appears in Vercel's logs.`,
      group: false,
    },
    null,
  );
  return [...rows.slice(0, fits), ...cron, marker];
}

/** Stores events and updates their error groups. Never throws. */
async function persist(all: { row: Row; group: boolean }[]): Promise<void> {
  try {
    const rows = await withinBudget(all);
    if (!rows.length) return;
    await db.insert(schema.appEvents).values(rows.map((r) => r.row));
    let alert = false;
    for (const { row, group } of rows) {
      if (!group || !row.fingerprint) continue;
      const g = schema.errorGroups;
      const reopen = sql`${g.status} = 'resolved'`;
      const [res] = await db
        .insert(g)
        .values({
          fingerprint: row.fingerprint,
          source: row.source,
          name: row.name,
          message: row.message,
          route: row.route,
          lastRelease: row.release,
        })
        .onConflictDoUpdate({
          target: g.fingerprint,
          set: {
            lastSeen: sql`now()`,
            count: sql`${g.count} + 1`,
            lastRelease: row.release,
            status: sql`case when ${reopen} then 'open' else ${g.status} end`,
            statusChangedAt: sql`case when ${reopen} then now() else ${g.statusChangedAt} end`,
            statusChangedBy: sql`case when ${reopen} then 'reopened: happened again' else ${g.statusChangedBy} end`,
            notifiedAt: sql`case when ${reopen} then null else ${g.notifiedAt} end`,
          },
        })
        .returning({ status: g.status, notifiedAt: g.notifiedAt });
      if (res?.status === "open" && !res.notifiedAt) alert = true;
    }
    if (alert) {
      const { alertNewErrors } = await import("./alerts");
      await alertNewErrors();
    }
  } catch (err) {
    console.error("event log write failed", err instanceof Error ? err.message : err);
  }
}

/** Records events and waits until they are stored (for places that must finish first: cron, onRequestError). */
export async function record(...events: LogEvent[]): Promise<void> {
  const requestId = events.some((e) => e.requestId === undefined) ? await currentRequestId() : null;
  const rows = events.map((e) => toRow(e, requestId));
  rows.forEach((r) => toConsole(r.row));
  await persist(rows);
}

/** Records events without blocking the caller. Use this in request handling. */
export function log(...events: LogEvent[]): void {
  const pending = record(...events);
  try {
    after(() => pending);
  } catch {
    // Outside a request (scripts): the promise still runs; it never rejects.
  }
}

export const logError = (source: EventSource, name: string, error: unknown, extra: Omit<LogEvent, "level" | "source" | "name" | "error"> = {}) =>
  log({ level: "error", source, name, error, ...extra });

/** Wraps a route handler: logs failed (5xx or thrown) and slow requests, with timing. */
export function observed<A extends unknown[]>(
  source: EventSource,
  handler: (req: Request, ...rest: A) => Promise<Response>,
  opts: { slowMs?: number } = {},
): (req: Request, ...rest: A) => Promise<Response> {
  const slowMs = opts.slowMs ?? 3000;
  return async (req, ...rest) => {
    const started = performance.now();
    const base = { source, route: new URL(req.url).pathname, method: req.method, requestId: req.headers.get("x-vercel-id") };
    try {
      const res = await handler(req, ...rest);
      const durationMs = performance.now() - started;
      // The handler logs the cause itself; this adds the timing and status without opening another error group.
      if (res.status >= 500) log({ ...base, level: "warn", name: "request.failed", message: `${req.method} ${base.route} answered ${res.status}`, status: res.status, durationMs });
      else if (durationMs > slowMs) log({ ...base, level: "warn", name: "request.slow", message: `${req.method} ${base.route} took ${Math.round(durationMs)} ms`, status: res.status, durationMs });
      return res;
    } catch (err) {
      // Next.js reports thrown errors to onRequestError (instrumentation.ts) as well; this adds the timing.
      log({ ...base, level: "warn", name: "request.threw", error: err, status: 500, durationMs: performance.now() - started, group: false });
      throw err;
    }
  };
}

// ---------- retention ----------

/** Deletes old events (14 days, errors 90) and keeps the table under its cap. Called by the daily job. */
export async function pruneEvents(): Promise<{ deleted: number }> {
  const e = schema.appEvents;
  const day = 86_400_000;
  const a = await db
    .delete(e)
    .where(and(ne(e.level, "error"), lt(e.at, new Date(Date.now() - RETENTION_DAYS.other * day))))
    .returning({ id: e.id });
  const b = await db.delete(e).where(lt(e.at, new Date(Date.now() - RETENTION_DAYS.error * day))).returning({ id: e.id });
  const c = await db.execute<{ id: string }>(
    sql`delete from ${e} where ${e.id} in (select ${e.id} from ${e} order by ${e.at} desc offset ${MAX_EVENTS}) returning ${e.id}`,
  );
  await db.delete(schema.errorGroups).where(lt(schema.errorGroups.lastSeen, new Date(Date.now() - RETENTION_DAYS.error * day)));
  return { deleted: a.length + b.length + c.length };
}

/** Marks groups as notified (used by the alert email). */
export async function markNotified(fingerprints: string[]): Promise<void> {
  if (!fingerprints.length) return;
  await db
    .update(schema.errorGroups)
    .set({ notifiedAt: new Date() })
    .where(and(inArray(schema.errorGroups.fingerprint, fingerprints), isNull(schema.errorGroups.notifiedAt), eq(schema.errorGroups.status, "open")));
}
