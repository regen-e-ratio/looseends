import "server-only";
import { notFound } from "next/navigation";
import { db, schema } from "@/db";
import { getCurrentUser, normalizeEmail } from "./auth";
import type { User } from "@/db/schema";

/** Back-office operators: the comma-separated addresses in ADMIN_EMAILS. Nobody when it isn't set. */
export function adminEmails(): string[] {
  return (process.env.ADMIN_EMAILS ?? "")
    .split(",")
    .map((e) => normalizeEmail(e))
    .filter(Boolean);
}

export function isAdmin(user: Pick<User, "email"> | null): boolean {
  return !!user && adminEmails().includes(normalizeEmail(user.email));
}

/**
 * The signed-in operator. Anyone else gets a plain 404, so the back office doesn't reveal that it exists.
 * Every back-office page (and action) must call this itself: the admin layout's check is not enough, because a
 * client-side navigation request renders only the page segment, without the layout (Next.js "partial rendering").
 * scripts/check-admin-guard.mjs (part of `npm run test:unit`) fails when a page forgets.
 */
export async function requireAdmin(): Promise<User> {
  const user = await getCurrentUser();
  if (!user || !isAdmin(user)) notFound();
  return user;
}

/** Records a back-office change. Every admin action calls this. */
export async function audit(
  admin: User,
  action: string,
  target: { id: string; email: string } | null,
  details?: Record<string, unknown>,
): Promise<void> {
  await db.insert(schema.adminAudit).values({
    adminEmail: admin.email,
    action,
    targetUserId: target?.id ?? null,
    targetEmail: target?.email ?? null,
    details: details ?? null,
  });
}

/** Formats a timestamp for the back office (UTC, to the minute). */
export function fmt(d: Date | null | undefined): string {
  if (!d) return "—";
  return d.toISOString().slice(0, 16).replace("T", " ") + " UTC";
}
