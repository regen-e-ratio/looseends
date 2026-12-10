import "server-only";
import { and, desc, eq, gte, ilike, inArray, isNotNull, lte, notInArray, or, sql, type SQL } from "drizzle-orm";
import { db, schema } from "@/db";
import { accessLevel } from "./billing-rules";
import { checkoutSettings, webhookSecret } from "./billing";
import { appUrl } from "./config";
import { decryptNullable } from "./crypto";
import { emailProvider, resendDeliveryStatus } from "./email";
import { messagingProvider } from "./messaging";
import { budgetUsage } from "./budget";
import { DAY_SECONDS, KEYS, userEmailLimit } from "./budget-rules";
import { peek } from "./rate-limit";
import { ITEM_KINDS } from "./items";
import { isClaimPending, nextCheckInDue, releaseDate } from "./switch-rules";
import { TABLES, columnsOf, display, tableConf } from "./admin-data";

/**
 * Read-only back-office queries, shared by the /admin pages and the MCP server's tools, so people and agents see
 * the same data computed the same way. Nothing here writes, and nothing decrypts vault contents or personal messages.
 */

const { users, recipients, items, itemRecipients, sessions, emailLog, billingEvents, adminAudit, userIdentities } = schema;

export const like = (q: string) => `%${q.replace(/[%_\\]/g, "\\$&")}%`;
const ago = (days: number) => sql.raw(`now() - interval '${Math.max(0, Math.floor(days))} days'`);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: string) => UUID.test(v);
/** A query asked for something that doesn't exist or isn't allowed (the caller's mistake, not a bug). */
export class QueryInputError extends Error {}

/** A fully qualified column reference for correlated subqueries in select lists (fixed identifiers only). */
export const outer = (table: string, column: string) => sql.raw(`"${table}"."${column}"`);

export const USER_FILTERS = {
  onboarded: { label: "Finished setup", where: isNotNull(users.onboardedAt) },
  not_onboarded: { label: "Still in setup", where: sql`${users.onboardedAt} is null` },
  members: { label: "Subscribers", where: inArray(users.billingStatus, ["active", "trialing", "past_due"]) },
  past_due: { label: "Payment failed", where: eq(users.billingStatus, "past_due") },
  ended: { label: "Subscription ended", where: inArray(users.billingStatus, ["canceled", "paused"]) },
  never_paid: { label: "Never subscribed", where: eq(users.billingStatus, "none") },
  switch_on: { label: "Switch on", where: eq(users.switchEnabled, true) },
  suspended: { label: "Suspended", where: isNotNull(users.suspendedAt) },
  warning: { label: "Reminding / claim pending", where: and(eq(users.switchEnabled, true), eq(users.switchStatus, "warning"))! },
  triggered: { label: "Released", where: eq(users.switchStatus, "triggered") },
  ready_unpaid: {
    label: "Has contacts, switch off",
    where: and(eq(users.switchEnabled, false), sql`exists (select 1 from ${recipients} where ${recipients.userId} = ${users.id})`)!,
  },
} satisfies Record<string, { label: string; where: SQL }>;
export type UserFilter = keyof typeof USER_FILTERS;
export const EMAIL_KINDS = ["login", "reminder", "release", "released_notice", "contact_added", "claim_invite", "claim_pending", "claim_rejected", "error_alert", "daily_digest", "renewal_reminder", "email_verification", "security_notice", "limit_alert"] as const;

// ---------- overview ----------

export async function overviewStats() {
  const [u] = await db
    .select({
      total: sql<number>`count(*)::int`,
      week: sql<number>`count(*) filter (where ${users.createdAt} > ${ago(7)})::int`,
      month: sql<number>`count(*) filter (where ${users.createdAt} > ${ago(30)})::int`,
      onboarded: sql<number>`count(*) filter (where ${users.onboardedAt} is not null)::int`,
      switchOn: sql<number>`count(*) filter (where ${users.switchEnabled})::int`,
      warning: sql<number>`count(*) filter (where ${users.switchEnabled} and ${users.switchStatus} = 'warning')::int`,
      triggered: sql<number>`count(*) filter (where ${users.switchStatus} = 'triggered')::int`,
      members: sql<number>`count(*) filter (where ${users.billingStatus} in ('active','trialing','past_due'))::int`,
      pastDue: sql<number>`count(*) filter (where ${users.billingStatus} = 'past_due')::int`,
      ended: sql<number>`count(*) filter (where ${users.billingStatus} in ('canceled','paused'))::int`,
      cancelling: sql<number>`count(*) filter (where ${users.billingCancelsAt} is not null and ${users.billingStatus} <> 'canceled')::int`,
    })
    .from(users);
  const [e] = await db
    .select({
      day: sql<number>`count(*) filter (where ${emailLog.createdAt} > ${ago(1)})::int`,
      failedWeek: sql<number>`count(*) filter (where ${emailLog.status} = 'failed' and ${emailLog.createdAt} > ${ago(7)})::int`,
    })
    .from(emailLog);
  const [p] = await db
    .select({
      week: sql<number>`count(*) filter (where ${billingEvents.receivedAt} > ${ago(7)})::int`,
      problems: sql<number>`count(*) filter (where ${billingEvents.outcome} not in ('applied','ignored') and ${billingEvents.receivedAt} > ${ago(30)})::int`,
    })
    .from(billingEvents);
  return { users: u, emails: e, payments: p };
}

/** Switches that are reminding, have a pending claim or were released, and failed payments. */
export async function needsAttention(limit = 20) {
  return db
    .select()
    .from(users)
    .where(or(sql`${users.switchEnabled} and ${users.switchStatus} <> 'active'`, eq(users.billingStatus, "past_due")))
    .orderBy(desc(users.warningStartedAt))
    .limit(limit);
}

export async function signupsBySource(days = 30) {
  return db
    .select({ source: users.signupSource, users: sql<number>`count(*)::int` })
    .from(users)
    .where(sql`${users.createdAt} > ${ago(days)}`)
    .groupBy(users.signupSource)
    .orderBy(desc(sql`count(*)`));
}

/** Sign-up funnel for accounts created in the last `days`, overall and per landing page. */
export async function funnel(days = 30) {
  // Drizzle leaves column names unqualified in a single-table select list, so the outer users.id is written out
  // (otherwise "id" would resolve to the subquery's own table).
  const hasItem = sql`exists (select 1 from ${items} where ${items.userId} = ${outer("users", "id")})`;
  const hasContact = sql`exists (select 1 from ${recipients} where ${recipients.userId} = ${outer("users", "id")})`;
  return db
    .select({
      source: sql<string>`coalesce(${users.signupSource}, 'direct')`,
      signedUp: sql<number>`count(*)::int`,
      finishedSetup: sql<number>`count(*) filter (where ${users.onboardedAt} is not null)::int`,
      addedAnItem: sql<number>`count(*) filter (where ${hasItem})::int`,
      addedAContact: sql<number>`count(*) filter (where ${hasContact})::int`,
      switchOn: sql<number>`count(*) filter (where ${users.switchEnabled})::int`,
      subscribed: sql<number>`count(*) filter (where ${users.billingStatus} <> 'none')::int`,
    })
    .from(users)
    .where(sql`${users.createdAt} > ${ago(days)}`)
    .groupBy(sql`coalesce(${users.signupSource}, 'direct')`)
    .orderBy(desc(sql`count(*)`));
}

// ---------- users ----------

export async function searchUsers(opts: { query?: string; filter?: UserFilter; limit: number; offset: number }) {
  const conds: SQL[] = [];
  if (opts.query) {
    const q = opts.query.trim();
    conds.push(
      or(
        ilike(users.email, like(q)),
        ilike(users.name, like(q)),
        sql`${users.id}::text = ${q.toLowerCase()}`,
        eq(users.billingCustomerId, q),
        eq(users.billingSubscriptionId, q),
        sql`exists (select 1 from ${recipients} where ${recipients.userId} = ${users.id} and ${recipients.email} ilike ${like(q)})`,
        sql`exists (select 1 from ${userIdentities} where ${userIdentities.userId} = ${users.id} and ${userIdentities.value} ilike ${like(q.replace(/[\s()-]/g, ""))})`,
      )!,
    );
  }
  if (opts.filter) conds.push(USER_FILTERS[opts.filter].where);
  const where = conds.length ? and(...conds) : undefined;
  const [{ total }] = await db.select({ total: sql<number>`count(*)::int` }).from(users).where(where);
  const rows = await db
    .select({
      user: users,
      contacts: sql<number>`(select count(*)::int from ${recipients} where ${recipients.userId} = ${users.id})`,
      items: sql<number>`(select count(*)::int from ${items} where ${items.userId} = ${users.id})`,
    })
    .from(users)
    .where(where)
    .orderBy(desc(users.createdAt))
    .limit(opts.limit)
    .offset(opts.offset);
  return { total, rows };
}

/** A user by id, or by any of their email addresses or phone numbers (phone in international form, e.g. +351…). */
export async function findUser(idOrEmail: string) {
  const v = idOrEmail.trim();
  if (isUuid(v)) return db.query.users.findFirst({ where: eq(users.id, v.toLowerCase()) });
  const byPrimary = await db.query.users.findFirst({ where: eq(users.email, v.toLowerCase()) });
  if (byPrimary) return byPrimary;
  const [row] = await db
    .select({ user: users })
    .from(userIdentities)
    .innerJoin(users, eq(users.id, userIdentities.userId))
    .where(eq(userIdentities.value, v.startsWith("+") ? v.replace(/[\s()-]/g, "") : v.toLowerCase()))
    .limit(1);
  return row?.user;
}

type UserRow = typeof users.$inferSelect;

/** Everything the back office knows about one user, in plain terms (vault contents excluded). */
export async function userDetail(u: UserRow) {
  const contacts = await db.select().from(recipients).where(eq(recipients.userId, u.id)).orderBy(recipients.createdAt);
  const vault = await db
    .select({ id: items.id, kind: items.kind, shareWithAll: items.shareWithAll, createdAt: items.createdAt, updatedAt: items.updatedAt })
    .from(items)
    .where(eq(items.userId, u.id))
    .orderBy(desc(items.updatedAt));
  const shares = vault.length ? await db.select().from(itemRecipients).where(inArray(itemRecipients.itemId, vault.map((v) => v.id))) : [];
  const [sess] = await db
    .select({ n: sql<number>`count(*)::int`, last: sql<string | null>`max(${sessions.createdAt})` })
    .from(sessions)
    .where(and(eq(sessions.userId, u.id), sql`${sessions.expiresAt} > now()`));
  const methods = await db.select().from(userIdentities).where(eq(userIdentities.userId, u.id)).orderBy(userIdentities.createdAt);
  const ownAddresses = new Set([u.email, ...methods.filter((m) => m.kind === "email").map((m) => m.value)]);
  const emails = await db
    .select({ id: emailLog.id, to: emailLog.to, kind: emailLog.kind, subject: emailLog.subject, status: emailLog.status, createdAt: emailLog.createdAt })
    .from(emailLog)
    .where(inArray(emailLog.to, [...ownAddresses, ...contacts.map((c) => c.email)]))
    .orderBy(desc(emailLog.createdAt))
    .limit(30);
  const payments = await db
    .select({ id: billingEvents.id, eventType: billingEvents.eventType, outcome: billingEvents.outcome, receivedAt: billingEvents.receivedAt })
    .from(billingEvents)
    .where(
      or(
        eq(billingEvents.userId, u.id),
        u.billingCustomerId ? eq(billingEvents.customerId, u.billingCustomerId) : sql`false`,
        u.billingSubscriptionId ? eq(billingEvents.subscriptionId, u.billingSubscriptionId) : sql`false`,
      ),
    )
    .orderBy(desc(billingEvents.receivedAt))
    .limit(20);
  const changes = await db.select().from(adminAudit).where(eq(adminAudit.targetUserId, u.id)).orderBy(desc(adminAudit.at)).limit(20);
  const claimant = contacts.find((c) => c.id === u.claimRecipientId);
  const on = u.switchEnabled;
  return {
    account: {
      id: u.id,
      email: u.email,
      name: u.name,
      signedUpAt: u.createdAt,
      signupSource: u.signupSource ?? "direct",
      signupCampaign: u.signupCampaign,
      finishedSetupAt: u.onboardedAt,
      activeSessions: sess.n,
      latestSignIn: sess.last,
      suspended: u.suspendedAt ? { since: u.suspendedAt, reason: u.suspendedReason } : null,
      emailsTriggeredToday: { count: await peek(KEYS.userEmails(u.id), DAY_SECONDS), limit: userEmailLimit(accessLevel(u)) },
      /** Every way this account can sign in; the primary email gets receipts and renewal reminders. */
      signInMethods: methods.map((m) => ({
        kind: m.kind,
        value: m.value,
        primary: m.kind === "email" && m.value === u.email,
        addedAt: m.createdAt,
        lastUsedToSignIn: m.lastUsedAt,
      })),
    },
    subscription: {
      status: u.billingStatus,
      access: accessLevel(u),
      paddleCustomerId: u.billingCustomerId,
      paddleSubscriptionId: u.billingSubscriptionId,
      paidUntil: u.billingPeriodEndsAt,
      endsOn: u.billingCancelsAt,
      lastUpdateFromPaddle: u.billingUpdatedAt,
    },
    releaseSwitch: {
      enabled: on,
      mode: u.switchMode,
      status: u.switchStatus,
      checkInEveryDays: u.checkInIntervalDays,
      gracePeriodDays: u.gracePeriodDays,
      lastCheckInAt: u.lastCheckInAt,
      nextCheckInDue: on && u.switchMode === "checkin" && u.switchStatus === "active" ? nextCheckInDue(u) : null,
      releaseIfNoAnswer: on && u.switchStatus !== "triggered" && (u.switchMode === "checkin" || u.switchStatus === "warning") ? releaseDate(u) : null,
      warningSince: u.warningStartedAt,
      lastReminderAt: u.lastReminderAt,
      claimPending: isClaimPending(u),
      claimMadeBy: claimant ? { name: claimant.name, email: claimant.email } : null,
      releasedAt: u.triggeredAt,
    },
    contacts: contacts.map((c) => ({
      id: c.id,
      name: c.name,
      email: c.email,
      addedAt: c.createdAt,
      toldAt: c.notifiedAt,
      claimLink: c.claimTokenHash ? { sentAt: c.claimLinkSentAt } : null,
      releaseEmailSentAt: c.releasedAt,
      hasAccessLink: Boolean(c.accessTokenHash),
      hasPersonalMessage: Boolean(c.personalMessage),
    })),
    vaultItems: vault.map((it) => ({
      id: it.id,
      kind: ITEM_KINDS[it.kind as keyof typeof ITEM_KINDS]?.label ?? it.kind,
      sharedWith: it.shareWithAll
        ? "everyone"
        : shares.filter((s) => s.itemId === it.id).map((s) => contacts.find((c) => c.id === s.recipientId)?.name ?? "unknown"),
      createdAt: it.createdAt,
      updatedAt: it.updatedAt,
    })),
    recentEmails: emails.map((m) => ({ ...m, to: ownAddresses.has(m.to) ? (m.to === u.email ? "the user" : `the user (${m.to})`) : m.to })),
    paddleEvents: payments,
    backOfficeChanges: changes.map((a) => ({ at: a.at, by: a.adminEmail, action: a.action, details: a.details })),
  };
}

// ---------- emails ----------

export async function listEmails(opts: {
  to?: string;
  kind?: string;
  status?: string;
  since?: Date;
  until?: Date;
  /** Only the last N days (an alternative to `since`). */
  lastDays?: number;
  limit: number;
  offset: number;
}) {
  const conds: SQL[] = [];
  if (opts.to) conds.push(ilike(emailLog.to, like(opts.to)));
  if (opts.kind) conds.push(eq(emailLog.kind, opts.kind));
  if (opts.status) conds.push(eq(emailLog.status, opts.status as "sent"));
  if (opts.since) conds.push(gte(emailLog.createdAt, opts.since));
  if (opts.until) conds.push(lte(emailLog.createdAt, opts.until));
  if (opts.lastDays) conds.push(sql`${emailLog.createdAt} > ${ago(opts.lastDays)}`);
  const where = conds.length ? and(...conds) : undefined;
  const [{ total }] = await db.select({ total: sql<number>`count(*)::int` }).from(emailLog).where(where);
  const rows = await db
    .select({
      id: emailLog.id,
      createdAt: emailLog.createdAt,
      to: emailLog.to,
      kind: emailLog.kind,
      subject: emailLog.subject,
      status: emailLog.status,
      error: emailLog.error,
      userId: users.id,
    })
    .from(emailLog)
    .leftJoin(users, eq(users.email, emailLog.to))
    .where(where)
    .orderBy(desc(emailLog.createdAt))
    .limit(opts.limit)
    .offset(opts.offset);
  return { total, rows };
}

/** One email with its redacted text (and HTML on request), and live delivery status when asked. */
export async function emailDetail(id: string, opts: { html?: boolean; delivery?: boolean } = {}) {
  if (!isUuid(id)) return null;
  const m = await db.query.emailLog.findFirst({ where: eq(emailLog.id, id) });
  if (!m) return null;
  const owner =
    (await db.query.users.findFirst({ columns: { id: true, email: true }, where: eq(users.email, m.to) })) ??
    (await db
      .select({ id: users.id, email: users.email })
      .from(recipients)
      .innerJoin(users, eq(users.id, recipients.userId))
      .where(eq(recipients.email, m.to))
      .limit(1)
      .then((r) => r[0]));
  return {
    id: m.id,
    sentAt: m.createdAt,
    to: m.to,
    account: owner ? { userId: owner.id, email: owner.email, recipientIs: owner.email === m.to ? "the user" : "a trusted contact" } : null,
    kind: m.kind,
    subject: m.subject,
    status: m.status,
    provider: m.provider,
    providerId: m.providerId,
    error: m.error,
    delivery: opts.delivery && m.provider === "resend" && m.providerId ? await resendDeliveryStatus(m.providerId) : undefined,
    text: decryptNullable(m.text),
    html: opts.html ? decryptNullable(m.html) : undefined,
  };
}

// ---------- payments ----------

export async function listPaymentEvents(opts: { query?: string; problemsOnly?: boolean; since?: Date; limit: number; offset: number }) {
  const conds: SQL[] = [];
  if (opts.query) {
    const q = opts.query.trim();
    conds.push(or(eq(billingEvents.subscriptionId, q), eq(billingEvents.customerId, q), eq(billingEvents.id, q), eq(billingEvents.eventType, q))!);
  }
  if (opts.problemsOnly) conds.push(notInArray(billingEvents.outcome, ["applied", "ignored"]));
  if (opts.since) conds.push(gte(billingEvents.receivedAt, opts.since));
  const where = conds.length ? and(...conds) : undefined;
  const [{ total }] = await db.select({ total: sql<number>`count(*)::int` }).from(billingEvents).where(where);
  const rows = await db
    .select({
      id: billingEvents.id,
      eventType: billingEvents.eventType,
      occurredAt: billingEvents.occurredAt,
      receivedAt: billingEvents.receivedAt,
      deliveries: billingEvents.deliveries,
      subscriptionId: billingEvents.subscriptionId,
      customerId: billingEvents.customerId,
      outcome: billingEvents.outcome,
      userId: billingEvents.userId,
      userEmail: users.email,
    })
    .from(billingEvents)
    .leftJoin(users, eq(users.id, billingEvents.userId))
    .where(where)
    .orderBy(desc(billingEvents.receivedAt))
    .limit(opts.limit)
    .offset(opts.offset);
  return { total, rows };
}

export async function paymentEvent(id: string) {
  return (await db.query.billingEvents.findFirst({ where: eq(billingEvents.id, id) })) ?? null;
}

// ---------- audit ----------

export async function listAudit(opts: { query?: string; actionPrefix?: string; since?: Date; limit: number; offset: number }) {
  const conds: SQL[] = [];
  if (opts.query) conds.push(or(ilike(adminAudit.action, like(opts.query)), ilike(adminAudit.targetEmail, like(opts.query)), ilike(adminAudit.adminEmail, like(opts.query)))!);
  if (opts.actionPrefix) conds.push(ilike(adminAudit.action, `${opts.actionPrefix.replace(/[%_\\]/g, "\\$&")}%`));
  if (opts.since) conds.push(gte(adminAudit.at, opts.since));
  const where = conds.length ? and(...conds) : undefined;
  const [{ total }] = await db.select({ total: sql<number>`count(*)::int` }).from(adminAudit).where(where);
  const rows = await db.select().from(adminAudit).where(where).orderBy(desc(adminAudit.at)).limit(opts.limit).offset(opts.offset);
  return { total, rows };
}

// ---------- database ----------

export async function tableCounts() {
  return Promise.all(
    Object.entries(TABLES).map(async ([name, t]) => ({
      table: name,
      label: t.label,
      description: t.description,
      rows: (await db.select({ n: sql<number>`count(*)::int` }).from(t.table))[0].n,
      columns: columnsOf(t).map(([key, c]) => ({
        key,
        column: c.name,
        hidden: t.encrypted?.includes(key) ? "encrypted" : t.secret?.includes(key) ? "secret (shortened)" : undefined,
      })),
    })),
  );
}

/** Rows of one table, with encrypted values and token hashes hidden exactly like the database browser. */
export async function queryTable(opts: { table: string; column?: string; equals?: string; search?: string; limit: number; offset: number }) {
  const conf = tableConf(opts.table);
  if (!conf) return null;
  const cols = columnsOf(conf);
  const byKey = Object.fromEntries(cols);
  const conds: SQL[] = [];
  if (opts.search) conds.push(sql`${conf.table}::text ilike ${like(opts.search)}`);
  if (opts.column) {
    if (!Object.hasOwn(byKey, opts.column)) throw new QueryInputError(`Unknown column "${opts.column}". Columns: ${cols.map(([k]) => k).join(", ")}`);
    if (conf.encrypted?.includes(opts.column) || conf.secret?.includes(opts.column)) throw new QueryInputError(`"${opts.column}" can't be filtered on.`);
    conds.push(sql`${byKey[opts.column]}::text = ${opts.equals ?? ""}`);
  }
  const where = conds.length ? and(...conds) : undefined;
  const [{ total }] = await db.select({ total: sql<number>`count(*)::int` }).from(conf.table).where(where);
  const rows = (await db.select().from(conf.table).where(where).orderBy(desc(byKey[conf.orderBy])).limit(opts.limit).offset(opts.offset)) as Record<
    string,
    unknown
  >[];
  return {
    total,
    rows: rows.map((r) => Object.fromEntries(cols.map(([k]) => [k, r[k] === null ? null : display(conf, k, r[k])]))),
  };
}

// ---------- system ----------

export async function systemStatus() {
  const leases = await db.select().from(schema.jobLeases);
  const limits = await db
    .select()
    .from(schema.rateLimits)
    .where(sql`${schema.rateLimits.windowStart} > now() - interval '1 day'`)
    .orderBy(desc(schema.rateLimits.count))
    .limit(30);
  return {
    siteUrl: appUrl(),
    environment: process.env.VERCEL_ENV ?? process.env.NODE_ENV ?? "unknown",
    email: { provider: emailProvider(), senderConfigured: Boolean(process.env.EMAIL_FROM) },
    /** WhatsApp codes for phone sign-in: "whatsapp", "console" (codes in the server log, development) or "off". */
    phoneSignIn: messagingProvider(),
    /** Today's use of each daily budget (resets at midnight UTC). */
    budgetsToday: await budgetUsage(),
    payments: { mode: checkoutSettings()?.environment ?? "off", webhookSecretSet: Boolean(webhookSecret()) },
    encryptionKeySet: (process.env.ENCRYPTION_KEY?.length ?? 0) >= 32,
    cronSecretSet: Boolean(process.env.CRON_SECRET),
    legalNameSet: Boolean(process.env.LEGAL_NAME),
    jobLocks: leases.map((l) => ({ name: l.name, running: l.lockedUntil > new Date(), lockedUntil: l.lockedUntil })),
    rateLimitsLast24h: limits.map((l) => ({ key: l.key, windowStart: l.windowStart, count: l.count })),
  };
}
