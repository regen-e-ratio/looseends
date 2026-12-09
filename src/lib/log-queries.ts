import "server-only";
import { and, asc, desc, eq, gte, ilike, inArray, isNotNull, lt, notInArray, or, sql, type SQL } from "drizzle-orm";
import { db, schema } from "@/db";
import type { EventLevel, EventSource } from "@/db/schema";
import type { AlertGroup, Digest } from "./email";
import { like, outer } from "./admin-queries";

/**
 * Read-only queries over the event log (app_events, error_groups), shared by /admin/logs, /admin/errors, the daily
 * digest and the MCP tools. Note: events from the "client" source were sent by browsers and are untrusted text.
 */

const { appEvents: ev, errorGroups: eg, users, emailLog, billingEvents } = schema;

export const LEVELS = ["debug", "info", "warn", "error"] as const satisfies readonly EventLevel[];
export const SOURCES = ["server", "client", "cron", "webhook", "email", "auth", "mcp"] as const satisfies readonly EventSource[];
export const GROUP_STATUSES = ["open", "resolved", "muted"] as const;

const hoursAgo = (h: number) => new Date(Date.now() - Math.max(0, h) * 3_600_000);

export type EventFilters = {
  /** This level and above. */
  minLevel?: EventLevel;
  source?: EventSource;
  /** Exact name, or a prefix ending in "." (e.g. "cron."). */
  name?: string;
  /** Text in the message or route. */
  query?: string;
  userId?: string;
  requestId?: string;
  fingerprint?: string;
  digest?: string;
  release?: string;
  since?: Date;
  /** Only the last N hours (computed by the database). */
  sinceHours?: number;
  until?: Date;
};

function eventWhere(f: EventFilters): SQL | undefined {
  const c: SQL[] = [];
  if (f.minLevel) c.push(inArray(ev.level, LEVELS.slice(LEVELS.indexOf(f.minLevel))));
  if (f.source) c.push(eq(ev.source, f.source));
  if (f.name) c.push(f.name.endsWith(".") ? ilike(ev.name, `${f.name.replace(/[%_\\]/g, "\\$&")}%`) : eq(ev.name, f.name));
  if (f.query) c.push(or(ilike(ev.message, like(f.query)), ilike(ev.route, like(f.query)))!);
  if (f.userId) c.push(eq(ev.userId, f.userId));
  if (f.requestId) c.push(eq(ev.requestId, f.requestId));
  if (f.fingerprint) c.push(eq(ev.fingerprint, f.fingerprint));
  if (f.digest) c.push(eq(ev.digest, f.digest));
  if (f.release) c.push(eq(ev.release, f.release));
  if (f.since) c.push(gte(ev.at, f.since));
  if (f.sinceHours) c.push(sql`${ev.at} > now() - make_interval(hours => ${Math.floor(f.sinceHours)})`);
  if (f.until) c.push(lt(ev.at, f.until));
  return c.length ? and(...c) : undefined;
}

const eventColumns = {
  id: ev.id,
  at: ev.at,
  level: ev.level,
  source: ev.source,
  name: ev.name,
  message: ev.message,
  fingerprint: ev.fingerprint,
  requestId: ev.requestId,
  digest: ev.digest,
  userId: ev.userId,
  userEmail: users.email,
  route: ev.route,
  method: ev.method,
  status: ev.status,
  durationMs: ev.durationMs,
  release: ev.release,
};

export async function listEvents(f: EventFilters & { limit: number; offset: number; withDetails?: boolean }) {
  const where = eventWhere(f);
  const [{ total }] = await db.select({ total: sql<number>`count(*)::int` }).from(ev).where(where);
  const rows = await db
    .select({ ...eventColumns, ...(f.withDetails ? { details: ev.details } : {}) })
    .from(ev)
    .leftJoin(users, eq(users.id, ev.userId))
    .where(where)
    .orderBy(desc(ev.at))
    .limit(f.limit)
    .offset(f.offset);
  return { total, rows };
}

export async function eventDetail(id: string) {
  const [row] = await db
    .select({ ...eventColumns, details: ev.details })
    .from(ev)
    .leftJoin(users, eq(users.id, ev.userId))
    .where(eq(ev.id, id));
  return row ?? null;
}

/**
 * Everything recorded for one request, oldest first, plus browser reports that carry the same error digest (the
 * error page the user saw).
 */
export async function requestTrace(requestId: string) {
  const own = await db
    .select({ ...eventColumns, details: ev.details })
    .from(ev)
    .leftJoin(users, eq(users.id, ev.userId))
    .where(eq(ev.requestId, requestId))
    .orderBy(asc(ev.at))
    .limit(200);
  const digests = [...new Set(own.map((e) => e.digest).filter((d): d is string => !!d))];
  const related = digests.length
    ? await db
        .select({ ...eventColumns, details: ev.details })
        .from(ev)
        .leftJoin(users, eq(users.id, ev.userId))
        .where(and(inArray(ev.digest, digests), or(sql`${ev.requestId} is null`, sql`${ev.requestId} <> ${requestId}`)))
        .orderBy(asc(ev.at))
        .limit(50)
    : [];
  return { events: own, related };
}

export async function userEvents(userId: string, limit = 20) {
  return (await listEvents({ userId, limit, offset: 0 })).rows;
}

// ---------- error groups ----------

const last24h = sql<number>`(select count(*)::int from ${ev} where ${ev.fingerprint} = ${outer("error_groups", "fingerprint")} and ${ev.at} > now() - interval '24 hours')`;

export async function listErrorGroups(opts: { status?: (typeof GROUP_STATUSES)[number] | "all"; source?: EventSource; query?: string; sort?: "recent" | "count"; limit: number; offset: number }) {
  const c: SQL[] = [];
  if (opts.status && opts.status !== "all") c.push(eq(eg.status, opts.status));
  if (opts.source) c.push(eq(eg.source, opts.source));
  if (opts.query) c.push(or(ilike(eg.message, like(opts.query)), ilike(eg.name, like(opts.query)), ilike(eg.route, like(opts.query)))!);
  const where = c.length ? and(...c) : undefined;
  const [{ total }] = await db.select({ total: sql<number>`count(*)::int` }).from(eg).where(where);
  const rows = await db
    .select({
      fingerprint: eg.fingerprint,
      source: eg.source,
      name: eg.name,
      message: eg.message,
      route: eg.route,
      firstSeen: eg.firstSeen,
      lastSeen: eg.lastSeen,
      count: eg.count,
      last24h,
      lastRelease: eg.lastRelease,
      status: eg.status,
      statusChangedAt: eg.statusChangedAt,
      statusChangedBy: eg.statusChangedBy,
    })
    .from(eg)
    .where(where)
    .orderBy(opts.sort === "count" ? desc(eg.count) : desc(eg.lastSeen))
    .limit(opts.limit)
    .offset(opts.offset);
  return { total, rows };
}

export async function errorGroupDetail(fingerprint: string, samples = 20) {
  const group = await db.query.errorGroups.findFirst({ where: eq(eg.fingerprint, fingerprint) });
  if (!group) return null;
  const recent = await db
    .select({ ...eventColumns, details: ev.details })
    .from(ev)
    .leftJoin(users, eq(users.id, ev.userId))
    .where(eq(ev.fingerprint, fingerprint))
    .orderBy(desc(ev.at))
    .limit(samples);
  const daily = await db
    .select({ day: sql<string>`to_char(date_trunc('day', ${ev.at}), 'YYYY-MM-DD')`, n: sql<number>`count(*)::int` })
    .from(ev)
    .where(and(eq(ev.fingerprint, fingerprint), gte(ev.at, hoursAgo(14 * 24))))
    .groupBy(sql`1`)
    .orderBy(sql`1`);
  const releases = await db
    .select({ release: ev.release, n: sql<number>`count(*)::int`, first: sql<Date>`min(${ev.at})`, last: sql<Date>`max(${ev.at})` })
    .from(ev)
    .where(eq(ev.fingerprint, fingerprint))
    .groupBy(ev.release)
    .orderBy(desc(sql`max(${ev.at})`))
    .limit(10);
  const [{ users: affectedUsers }] = await db
    .select({ users: sql<number>`count(distinct ${ev.userId})::int` })
    .from(ev)
    .where(eq(ev.fingerprint, fingerprint));
  return { group, recent, daily, releases, affectedUsers };
}

// ---------- daily job, vitals, summary ----------

export async function cronRuns(days = 14) {
  return db
    .select({ id: ev.id, at: ev.at, name: ev.name, level: ev.level, message: ev.message, durationMs: ev.durationMs, release: ev.release, details: ev.details })
    .from(ev)
    .where(and(inArray(ev.name, ["cron.run", "cron.failed"]), gte(ev.at, hoursAgo(days * 24))))
    .orderBy(desc(ev.at))
    .limit(200);
}

/** 75th percentile of each Web Vital from the sampled browser reports. */
export async function webVitals(days = 7) {
  return db
    .select({
      name: sql<string>`${ev.details}->>'metric'`,
      p75: sql<number>`percentile_cont(0.75) within group (order by (${ev.details}->>'value')::float)`,
      n: sql<number>`count(*)::int`,
    })
    .from(ev)
    .where(and(eq(ev.name, "web_vital"), gte(ev.at, hoursAgo(days * 24))))
    .groupBy(sql`1`)
    .orderBy(sql`1`);
}

export async function eventStats() {
  const [counts] = await db
    .select({
      errors24h: sql<number>`count(*) filter (where ${ev.level} = 'error' and ${ev.at} > now() - interval '24 hours')::int`,
      warnings24h: sql<number>`count(*) filter (where ${ev.level} = 'warn' and ${ev.at} > now() - interval '24 hours')::int`,
      total: sql<number>`count(*)::int`,
    })
    .from(ev);
  const [{ open }] = await db.select({ open: sql<number>`count(*)::int` }).from(eg).where(eq(eg.status, "open"));
  const [lastCron] = await db
    .select({ at: ev.at, name: ev.name, message: ev.message, hoursAgo: sql<number>`extract(epoch from now() - ${ev.at})::float / 3600` })
    .from(ev)
    .where(inArray(ev.name, ["cron.run", "cron.failed"]))
    .orderBy(desc(ev.at))
    .limit(1);
  const [size] = (await db.execute(sql`select pg_total_relation_size('app_events')::bigint as bytes`)) as unknown as { bytes: string }[];
  return { ...counts, openGroups: open, lastCron: lastCron ?? null, tableBytes: Number(size?.bytes ?? 0) };
}

function asAlertGroup(g: { fingerprint: string; source: string; name: string; message: string | null; route: string | null; count: number; statusChangedBy?: string | null }): AlertGroup {
  return { ...g, reopened: !!g.statusChangedBy?.startsWith("reopened") };
}

/** Open groups nobody was told about yet (for the hourly alert). */
export async function unnotifiedGroups(limit = 20): Promise<AlertGroup[]> {
  const rows = await db
    .select()
    .from(eg)
    .where(and(eq(eg.status, "open"), sql`${eg.notifiedAt} is null`))
    .orderBy(asc(eg.firstSeen))
    .limit(limit);
  return rows.map(asAlertGroup);
}

export async function digestData(): Promise<Digest> {
  const since = hoursAgo(24);
  const [counts] = await db
    .select({
      error: sql<number>`count(*) filter (where ${ev.level} = 'error')::int`,
      warn: sql<number>`count(*) filter (where ${ev.level} = 'warn')::int`,
    })
    .from(ev)
    .where(gte(ev.at, since));
  const newErrors = (
    await db
      .select()
      .from(eg)
      .where(and(or(gte(eg.firstSeen, since), and(gte(eg.statusChangedAt, since), ilike(eg.statusChangedBy, "reopened%")))!, notInArray(eg.status, ["muted"])))
      .orderBy(desc(eg.count))
      .limit(10)
  ).map(asAlertGroup);
  const top = await db
    .select({ fingerprint: ev.fingerprint, n: sql<number>`count(*)::int` })
    .from(ev)
    .innerJoin(eg, eq(eg.fingerprint, ev.fingerprint))
    .where(and(gte(ev.at, since), isNotNull(ev.fingerprint), notInArray(eg.status, ["muted"])))
    .groupBy(ev.fingerprint)
    .orderBy(desc(sql`count(*)`))
    .limit(5);
  const topGroups = top.length ? await db.select().from(eg).where(inArray(eg.fingerprint, top.map((t) => t.fingerprint!))) : [];
  const topErrors = top
    .map((t) => topGroups.find((g) => g.fingerprint === t.fingerprint))
    .filter((g) => !!g)
    .map((g) => ({ ...asAlertGroup(g), count: top.find((t) => t.fingerprint === g.fingerprint)!.n }));
  const [{ open }] = await db.select({ open: sql<number>`count(*)::int` }).from(eg).where(eq(eg.status, "open"));
  const runs = await db
    .select({ at: ev.at, name: ev.name, message: ev.message })
    .from(ev)
    .where(and(inArray(ev.name, ["cron.run", "cron.failed"]), gte(ev.at, since)))
    .orderBy(asc(ev.at));
  const [mail] = await db
    .select({
      sent: sql<number>`count(*) filter (where ${emailLog.status} <> 'failed')::int`,
      failed: sql<number>`count(*) filter (where ${emailLog.status} = 'failed')::int`,
    })
    .from(emailLog)
    .where(gte(emailLog.createdAt, since));
  const [{ problems }] = await db
    .select({ problems: sql<number>`count(*)::int` })
    .from(billingEvents)
    .where(and(gte(billingEvents.receivedAt, since), notInArray(billingEvents.outcome, ["applied", "ignored"])));
  const [{ signups }] = await db.select({ signups: sql<number>`count(*)::int` }).from(users).where(gte(users.createdAt, since));
  const vitals = await webVitals(1);
  return {
    events: counts,
    newErrors,
    topErrors,
    openErrors: open,
    cronRuns: runs.map((r) => ({ at: r.at, ok: r.name === "cron.run", summary: r.message ?? "" })),
    emailsFailed: mail.failed,
    emailsSent: mail.sent,
    paymentProblems: problems,
    signups,
    clientVitals: vitals.filter((v) => ["LCP", "INP", "CLS"].includes(v.name)),
  };
}
