import "server-only";
import { headers } from "next/headers";
import { and, eq, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import { hashToken } from "./crypto";
import { log } from "./log";
import { KEYS, PERSONAL, windowStart } from "./budget-rules";

const { rateLimits } = schema;

/**
 * Adds `by` to `key`'s counter for the current fixed window and returns the new total. One atomic upsert, so it
 * works across serverless instances without extra infrastructure.
 */
export async function hit(key: string, windowSeconds: number, by = 1): Promise<number> {
  const [row] = await db
    .insert(rateLimits)
    .values({ key, windowStart: windowStart(windowSeconds), count: by })
    .onConflictDoUpdate({ target: [rateLimits.key, rateLimits.windowStart], set: { count: sql`${rateLimits.count} + ${by}` } })
    .returning({ count: rateLimits.count });
  return row.count;
}

/** The counter's total for the current window (or the window containing `at`), without adding to it. */
export async function peek(key: string, windowSeconds: number, at = Date.now()): Promise<number> {
  const [row] = await db
    .select({ count: rateLimits.count })
    .from(rateLimits)
    .where(and(eq(rateLimits.key, key), eq(rateLimits.windowStart, windowStart(windowSeconds, at))));
  return row?.count ?? 0;
}

/**
 * Counts one hit for `key` in the current fixed window and says whether it is still within `limit`.
 * `userId` is recorded with the warning when the limit is first reached, so the back office shows who it was.
 */
export async function allow(key: string, limit: number, windowSeconds: number, opts: { userId?: string } = {}): Promise<boolean> {
  const count = await hit(key, windowSeconds);
  // Recorded once per window (the first refused hit), so a flood doesn't flood the log too. The key's identifiers
  // (emails, hashed IPs, ids) are left out: only its kind, e.g. "login:ip". The event log's own counter is left out,
  // since recording would write to the log it protects.
  if (count === limit + 1 && !key.startsWith("alert:") && !key.startsWith("budget:events")) {
    const kind = key.split(":").filter((p) => /^[a-z_]{2,20}$/.test(p)).slice(0, 2).join(":");
    log({
      level: "warn",
      source: "auth",
      name: "auth.rate_limited",
      message: `Rate limit reached: ${kind} (${limit} per ${windowSeconds}s)`,
      userId: opts.userId,
      details: { kind, limit, windowSeconds },
    });
  }
  return count <= limit;
}

/**
 * The client's IP as set by Vercel's edge (which overwrites client-sent values), hashed with a server
 * secret so raw IPs are never stored. Null when there is no IP header (local development).
 */
export async function clientKey(): Promise<string | null> {
  const h = await headers();
  const ip = h.get("x-real-ip") ?? h.get("x-forwarded-for")?.split(",")[0]?.trim();
  return ip ? hashToken(`ip:${process.env.ENCRYPTION_KEY ?? ""}:${ip}`).slice(0, 32) : null;
}

/** Limits on sign-ins and claims (email budgets: budget-rules.ts). */
export const LIMITS = {
  loginPerEmail: { limit: 5, window: 15 * 60 },
  loginPerIp: { limit: 20, window: 60 * 60 },
  /** How often one trusted contact can open a claim. */
  claimsPerContactPerDay: { limit: 3, window: 24 * 60 * 60 },
} as const;

/** A limit was reached. The message is written for the person who hit it. */
export class RateLimited extends Error {}

export const TOO_MANY_WRITES = "You've made a lot of changes in the last hour. Please wait a little and try again.";

/**
 * Saves and deletes one account can make an hour (vault, contacts, settings, setup). Generous for a person, but stops
 * a script from churning the database. Never used on checking in or rejecting a claim, nor on deleting the account.
 */
export function writeAllowed(userId: string): Promise<boolean> {
  return allow(KEYS.writes(userId), PERSONAL.writesPerHour, 3600, { userId });
}
