import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import { hashToken, newToken } from "./crypto";
import { LOGIN_TOKEN_MINUTES, SESSION_DAYS } from "./config";
import { needsAutoCheckIn, recordActivity } from "./switch";
import { accessLevel } from "./billing-rules";
import type { User } from "@/db/schema";

const COOKIE = "le_session";
const { users, sessions, loginTokens } = schema;

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export type Attribution = { signupSource: string | null; signupCampaign: string | null };

/** Creates a single-use login token. Returns null if this email asked for too many recently. */
export async function createLoginToken(email: string, attribution?: Attribution, nextPath?: string | null): Promise<string | null> {
  const [{ recent }] = await db
    .select({ recent: sql<number>`count(*)::int` })
    .from(loginTokens)
    .where(and(eq(loginTokens.email, email), gt(loginTokens.createdAt, new Date(Date.now() - 15 * 60_000))));
  if (recent >= 5) return null;

  const { token, hash } = newToken();
  await db.insert(loginTokens).values({
    tokenHash: hash,
    email,
    expiresAt: new Date(Date.now() + LOGIN_TOKEN_MINUTES * 60_000),
    ...attribution,
    nextPath: nextPath ?? null,
  });
  return token;
}

/** Atomically consumes a login token. Returns the email (and attribution) it was issued for, or null. */
export async function consumeLoginToken(token: string): Promise<({ email: string; nextPath: string | null } & Attribution) | null> {
  const rows = await db
    .update(loginTokens)
    .set({ usedAt: new Date() })
    .where(
      and(eq(loginTokens.tokenHash, hashToken(token)), isNull(loginTokens.usedAt), gt(loginTokens.expiresAt, new Date())),
    )
    .returning({
      email: loginTokens.email,
      signupSource: loginTokens.signupSource,
      signupCampaign: loginTokens.signupCampaign,
      nextPath: loginTokens.nextPath,
    });
  return rows[0] ?? null;
}

export async function peekLoginToken(token: string): Promise<string | null> {
  const row = await db.query.loginTokens.findFirst({
    where: and(eq(loginTokens.tokenHash, hashToken(token)), isNull(loginTokens.usedAt), gt(loginTokens.expiresAt, new Date())),
  });
  return row?.email ?? null;
}

export async function startSession(userId: string): Promise<void> {
  const { token, hash } = newToken();
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 86_400_000);
  await db.insert(sessions).values({ tokenHash: hash, userId, expiresAt });
  (await cookies()).set(COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    expires: expiresAt,
  });
}

export async function endSession(): Promise<void> {
  const jar = await cookies();
  const token = jar.get(COOKIE)?.value;
  if (token) await db.delete(sessions).where(eq(sessions.tokenHash, hashToken(token)));
  jar.delete(COOKIE);
}

/**
 * Current user or null. Deduplicated per request.
 * Any signed-in visit counts as a check-in (at most once an hour; see recordActivity for the rules).
 */
export const getCurrentUser = cache(async () => {
  const token = (await cookies()).get(COOKIE)?.value;
  if (!token) return null;
  const rows = await db
    .select({ user: users })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(and(eq(sessions.tokenHash, hashToken(token)), gt(sessions.expiresAt, new Date())))
    .limit(1);
  const user = rows[0]?.user ?? null;
  // A suspended account is signed out everywhere (its sessions are also deleted when it is suspended).
  if (user?.suspendedAt) return null;
  if (user && needsAutoCheckIn(user)) return recordActivity(user);
  return user;
});

/**
 * The signed-in user's id from a Cookie header, without any side effect (no check-in). For error reports and
 * telemetry, which must not count as the user being active.
 */
export async function userIdFromCookieHeader(cookieHeader: string | null | undefined): Promise<string | null> {
  const token = cookieHeader
    ?.split(";")
    .map((c) => c.trim())
    .find((c) => c.startsWith(`${COOKIE}=`))
    ?.slice(COOKIE.length + 1);
  if (!token) return null;
  try {
    const [row] = await db
      .select({ userId: sessions.userId })
      .from(sessions)
      .where(and(eq(sessions.tokenHash, hashToken(decodeURIComponent(token))), gt(sessions.expiresAt, new Date())))
      .limit(1);
    return row?.userId ?? null;
  } catch {
    return null;
  }
}

export async function requireUser() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  return user;
}

/** Where a signed-in user belongs: the guided setup first, then the dashboard. */
export function startPage(user: User): string {
  return user.onboardedAt ? "/dashboard" : "/onboarding";
}

/**
 * Turning the release switch on needs a subscription (everything else is free). A switch that is already on
 * keeps running when a subscription ends: a card stops working when its owner dies, and that must never
 * stop their instructions from arriving.
 */
export function canTurnOnSwitch(user: User): boolean {
  return accessLevel(user) === "member";
}
