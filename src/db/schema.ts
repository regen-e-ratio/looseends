import {
  boolean,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const tz = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull().unique(),
  name: text("name"),
  createdAt: tz("created_at").notNull().defaultNow(),
  /** Landing page slug the user signed up from (src/marketing), e.g. "crypto". Null = homepage/direct. */
  signupSource: text("signup_source"),
  /** UTM parameters of the ad that brought them, as a query string, e.g. "utm_source=meta&utm_campaign=oct". */
  signupCampaign: text("signup_campaign"),
  /** Set when the user finishes (or skips) the first-time setup at /onboarding. Null = show onboarding. */
  onboardedAt: tz("onboarded_at"),

  // Dead man's switch
  switchEnabled: boolean("switch_enabled").notNull().default(false),
  /**
   * How a release is triggered (never both):
   * - checkin: we email the user every N days; missed check-ins + grace period → release
   * - claim:   no emails; a trusted contact requests access and the user has gracePeriodDays to reject it
   */
  switchMode: text("switch_mode").$type<"checkin" | "claim">().notNull().default("checkin"),
  /** active = nothing pending, warning = reminders being sent / claim pending, triggered = info released */
  switchStatus: text("switch_status").$type<"active" | "warning" | "triggered">().notNull().default("active"),
  checkInIntervalDays: integer("check_in_interval_days").notNull().default(30),
  /** checkin mode: days of reminders before release. claim mode: days the user has to reject a claim. */
  gracePeriodDays: integer("grace_period_days").notNull().default(14),
  lastCheckInAt: tz("last_check_in_at").notNull().defaultNow(),
  warningStartedAt: tz("warning_started_at"),
  lastReminderAt: tz("last_reminder_at"),
  triggeredAt: tz("triggered_at"),
  /** claim mode: the trusted contact whose access request is pending (status = warning). */
  claimRecipientId: uuid("claim_recipient_id"),
  /** encrypted one-click "I'm OK" token included in reminder emails (stable for one warning period) */
  checkInToken: text("check_in_token"),

  // Subscription (Paddle is the merchant of record; see src/lib/billing.ts). Written only from Paddle's data.
  /** none = never subscribed. Otherwise Paddle's subscription status. */
  billingStatus: text("billing_status").$type<BillingStatus>().notNull().default("none"),
  billingCustomerId: text("billing_customer_id"),
  billingSubscriptionId: text("billing_subscription_id"),
  /** End of the period that has been paid for (the next renewal date while active). */
  billingPeriodEndsAt: tz("billing_period_ends_at"),
  /** Set when the subscription is scheduled to end (the user cancelled; it runs until this date). */
  billingCancelsAt: tz("billing_cancels_at"),
  /** Paddle's updated_at of the subscription state stored here. Older data (late webhooks) is ignored. */
  billingUpdatedAt: tz("billing_updated_at"),
  /** The renewal date (billingPeriodEndsAt) the yearly renewal reminder was sent for: one reminder per renewal. */
  renewalReminderFor: tz("renewal_reminder_for"),
  /**
   * Set by an admin to stop an abusive account: it can't sign in or send anything, and its release switch is paused
   * (no reminders, nothing released) until the suspension is lifted.
   */
  suspendedAt: tz("suspended_at"),
  /** Why, in the admin's words (shown to admins only). */
  suspendedReason: text("suspended_reason"),
});

export type BillingStatus = "none" | "active" | "trialing" | "past_due" | "paused" | "canceled";

export const sessions = pgTable(
  "sessions",
  {
    tokenHash: text("token_hash").primaryKey(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    createdAt: tz("created_at").notNull().defaultNow(),
    expiresAt: tz("expires_at").notNull(),
  },
  (t) => [index("sessions_user_idx").on(t.userId)],
);

export const loginTokens = pgTable(
  "login_tokens",
  {
    tokenHash: text("token_hash").primaryKey(),
    email: text("email").notNull(),
    createdAt: tz("created_at").notNull().defaultNow(),
    expiresAt: tz("expires_at").notNull(),
    usedAt: tz("used_at"),
    /** Attribution carried from the landing page to account creation (see users.signupSource). */
    signupSource: text("signup_source"),
    signupCampaign: text("signup_campaign"),
    /** Where to go after signing in (only the OAuth consent page and the back office; see safeNextPath). */
    nextPath: text("next_path"),
  },
  (t) => [index("login_tokens_email_idx").on(t.email)],
);

export const recipients = pgTable(
  "recipients",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    email: text("email").notNull(),
    /** encrypted */
    personalMessage: text("personal_message"),
    createdAt: tz("created_at").notNull().defaultNow(),
    notifiedAt: tz("notified_at"),
    /** sha256 of the access link token, set when the switch is triggered */
    accessTokenHash: text("access_token_hash").unique(),
    /** sha256 of this contact's personal "request access" link (claim mode only). */
    claimTokenHash: text("claim_token_hash").unique(),
    /** Set by whichever cron run is sending this contact's release email, so two runs never both send. */
    releaseAttemptAt: tz("release_attempt_at"),
    claimLinkSentAt: tz("claim_link_sent_at"),
    releasedAt: tz("released_at"),
  },
  (t) => [index("recipients_user_idx").on(t.userId)],
);

export const items = pgTable(
  "items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    /** encrypted JSON of ItemPayload */
    payload: text("payload").notNull(),
    shareWithAll: boolean("share_with_all").notNull().default(true),
    createdAt: tz("created_at").notNull().defaultNow(),
    updatedAt: tz("updated_at").notNull().defaultNow(),
  },
  (t) => [index("items_user_idx").on(t.userId)],
);

export const itemRecipients = pgTable(
  "item_recipients",
  {
    itemId: uuid("item_id").notNull().references(() => items.id, { onDelete: "cascade" }),
    recipientId: uuid("recipient_id").notNull().references(() => recipients.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.itemId, t.recipientId] })],
);

/**
 * Ways to sign in to an account: its email addresses and phone numbers, all verified. An account is its user id,
 * not an address: people can add addresses, change which one is primary (users.email, where receipts and
 * renewal reminders go) and remove old ones. Every address is unique across all accounts.
 */
export const userIdentities = pgTable(
  "user_identities",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    /** email: a lower-case address; phone: E.164 (+ and digits), reached through a messaging app (WhatsApp). */
    kind: text("kind").$type<"email" | "phone">().notNull(),
    value: text("value").notNull(),
    verifiedAt: tz("verified_at").notNull().defaultNow(),
    lastUsedAt: tz("last_used_at"),
    createdAt: tz("created_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("user_identities_kind_value_idx").on(t.kind, t.value), index("user_identities_user_idx").on(t.userId)],
);

/** A link emailed to an address someone wants to add to their account. Only its hash is stored. */
export const emailVerifications = pgTable(
  "email_verifications",
  {
    tokenHash: text("token_hash").primaryKey(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    createdAt: tz("created_at").notNull().defaultNow(),
    expiresAt: tz("expires_at").notNull(),
    usedAt: tz("used_at"),
  },
  (t) => [index("email_verifications_user_idx").on(t.userId)],
);

/**
 * One-time codes sent to a phone through a messaging app: to sign in (purpose "login"), or to prove a phone
 * belongs to the person adding it (purpose "verify"). Only a hash of the code is stored; few attempts allowed.
 */
export const phoneCodes = pgTable(
  "phone_codes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    phone: text("phone").notNull(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    purpose: text("purpose").$type<"login" | "verify">().notNull(),
    codeHash: text("code_hash").notNull(),
    attempts: integer("attempts").notNull().default(0),
    createdAt: tz("created_at").notNull().defaultNow(),
    expiresAt: tz("expires_at").notNull(),
    usedAt: tz("used_at"),
  },
  (t) => [index("phone_codes_phone_idx").on(t.phone, t.createdAt)],
);

export type User = typeof users.$inferSelect;
export type UserIdentity = typeof userIdentities.$inferSelect;
export type Recipient = typeof recipients.$inferSelect;
export type ItemRow = typeof items.$inferSelect;

/** Fixed-window counters for rate limiting (sign-in emails, user-triggered emails, claims). */
export const rateLimits = pgTable(
  "rate_limits",
  {
    key: text("key").notNull(),
    windowStart: tz("window_start").notNull(),
    count: integer("count").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.key, t.windowStart] })],
);

/** Short leases so a scheduled job never runs twice at the same time (Vercel may deliver a cron twice). */
export const jobLeases = pgTable("job_leases", {
  name: text("name").primaryKey(),
  lockedUntil: tz("locked_until").notNull(),
});

/**
 * Every email the app sent or tried to send, for the back office. Links carrying secret tokens are redacted before
 * storage (a leaked log must never open a vault or sign anyone in) and the bodies are encrypted. Kept 180 days.
 */
export const emailLog = pgTable(
  "email_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    createdAt: tz("created_at").notNull().defaultNow(),
    to: text("to").notNull(),
    subject: text("subject").notNull(),
    /** Which template: login, reminder, release, released_notice, contact_added, claim_invite, claim_pending, claim_rejected. */
    kind: text("kind").notNull(),
    /** sent = accepted by the provider; failed = the provider refused or was unreachable; logged = printed (development). */
    status: text("status").$type<"sent" | "failed" | "logged">().notNull(),
    provider: text("provider").notNull(),
    /** The provider's id for the message (Resend), used to look up its delivery status. */
    providerId: text("provider_id"),
    error: text("error"),
    /** encrypted, redacted */
    html: text("html"),
    /** encrypted, redacted */
    text: text("text"),
  },
  (t) => [index("email_log_to_idx").on(t.to), index("email_log_created_idx").on(t.createdAt)],
);

/** Every verified Paddle webhook, as received, with what we did with it. */
export const billingEvents = pgTable(
  "billing_events",
  {
    /** Paddle's event_id (retries of the same event share it). */
    id: text("id").primaryKey(),
    eventType: text("event_type").notNull(),
    occurredAt: tz("occurred_at"),
    receivedAt: tz("received_at").notNull().defaultNow(),
    /** How many times Paddle delivered it. */
    deliveries: integer("deliveries").notNull().default(1),
    subscriptionId: text("subscription_id"),
    customerId: text("customer_id"),
    userId: uuid("user_id"),
    /** applied, ignored, no user, invalid payload, or the error that made Paddle retry. */
    outcome: text("outcome").notNull(),
    payload: jsonb("payload").notNull(),
  },
  (t) => [index("billing_events_received_idx").on(t.receivedAt), index("billing_events_user_idx").on(t.userId)],
);

/** Every change made in the back office (who, what, to whom). Kept after the user is deleted. */
export const adminAudit = pgTable(
  "admin_audit",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    at: tz("at").notNull().defaultNow(),
    adminEmail: text("admin_email").notNull(),
    action: text("action").notNull(),
    targetUserId: uuid("target_user_id"),
    targetEmail: text("target_email"),
    details: jsonb("details"),
  },
  (t) => [index("admin_audit_at_idx").on(t.at), index("admin_audit_target_idx").on(t.targetUserId)],
);

export type EmailLogRow = typeof emailLog.$inferSelect;

// ---------- OAuth for the back-office MCP server (src/lib/oauth.ts) ----------

/**
 * Apps allowed to ask for access (e.g. Claude). `dcr` = registered through dynamic client registration (RFC 7591);
 * `cimd` = identified by the URL of its client metadata document, fetched and cached here.
 */
export const oauthClients = pgTable("oauth_clients", {
  /** Our random id (dcr) or the metadata document URL (cimd). */
  id: text("id").primaryKey(),
  kind: text("kind").$type<"dcr" | "cimd">().notNull(),
  name: text("name").notNull(),
  redirectUris: jsonb("redirect_uris").$type<string[]>().notNull(),
  clientUri: text("client_uri"),
  createdAt: tz("created_at").notNull().defaultNow(),
  /** cimd: when the metadata document was last fetched. */
  fetchedAt: tz("fetched_at"),
});

/** One connection: an admin allowed a client to use the back office. Revoking it ends every token at once. */
export const oauthGrants = pgTable(
  "oauth_grants",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    clientId: text("client_id").notNull().references(() => oauthClients.id, { onDelete: "cascade" }),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    /** Space-separated scopes, e.g. "admin:read". */
    scope: text("scope").notNull(),
    /** The resource (RFC 8707) the tokens are for: this app's MCP endpoint. */
    resource: text("resource").notNull(),
    /** The redirect URI used when access was granted (its host is shown in the back office). */
    redirectUri: text("redirect_uri").notNull(),
    createdAt: tz("created_at").notNull().defaultNow(),
    lastUsedAt: tz("last_used_at"),
    revokedAt: tz("revoked_at"),
    /** Why it was revoked: by an admin, a reused code or refresh token, the user lost admin rights… */
    revokedReason: text("revoked_reason"),
  },
  (t) => [index("oauth_grants_user_idx").on(t.userId)],
);

/** Single-use authorization codes (PKCE S256), valid for a few minutes. Only their hash is stored. */
export const oauthCodes = pgTable("oauth_codes", {
  codeHash: text("code_hash").primaryKey(),
  grantId: uuid("grant_id").notNull().references(() => oauthGrants.id, { onDelete: "cascade" }),
  redirectUri: text("redirect_uri").notNull(),
  codeChallenge: text("code_challenge").notNull(),
  expiresAt: tz("expires_at").notNull(),
  usedAt: tz("used_at"),
});

/** Access tokens (1 hour) and refresh tokens (rotated on every use). Only their hash is stored. */
export const oauthTokens = pgTable(
  "oauth_tokens",
  {
    tokenHash: text("token_hash").primaryKey(),
    grantId: uuid("grant_id").notNull().references(() => oauthGrants.id, { onDelete: "cascade" }),
    kind: text("kind").$type<"access" | "refresh">().notNull(),
    createdAt: tz("created_at").notNull().defaultNow(),
    expiresAt: tz("expires_at").notNull(),
    /** Refresh tokens: set when exchanged. Using one again means it leaked, and the whole grant is revoked. */
    usedAt: tz("used_at"),
  },
  (t) => [index("oauth_tokens_grant_idx").on(t.grantId)],
);

export type OAuthClient = typeof oauthClients.$inferSelect;
export type OAuthGrant = typeof oauthGrants.$inferSelect;

// ---------- Observability (src/lib/log.ts): our own small event store, read by the back office and the MCP server ----------

export type EventLevel = "debug" | "info" | "warn" | "error";
/** Where an event came from: server = request handling, client = browsers (untrusted), the rest = subsystems. */
export type EventSource = "server" | "client" | "cron" | "webhook" | "email" | "auth" | "mcp";

/**
 * Errors, warnings and notable events. Kept 14 days (errors 90). Never holds request bodies, tokens, vault data or
 * email addresses: everything goes through the scrubber in src/lib/log.ts first.
 */
export const appEvents = pgTable(
  "app_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    at: tz("at").notNull().defaultNow(),
    level: text("level").$type<EventLevel>().notNull(),
    source: text("source").$type<EventSource>().notNull(),
    /** Dotted event name, e.g. request.error, client.error, cron.run, email.failed, auth.rate_limited, web_vital. */
    name: text("name").notNull(),
    message: text("message"),
    /** Groups identical errors (error_groups). */
    fingerprint: text("fingerprint"),
    /** Vercel's request id (x-vercel-id): every event of one request shares it. */
    requestId: text("request_id"),
    /** Next.js error digest: the same value appears on the error page the browser saw. */
    digest: text("digest"),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    route: text("route"),
    method: text("method"),
    status: integer("status"),
    durationMs: integer("duration_ms"),
    /** Short git commit of the deployment. */
    release: text("release"),
    details: jsonb("details").$type<Record<string, unknown>>(),
  },
  (t) => [
    index("app_events_at_idx").on(t.at),
    index("app_events_level_at_idx").on(t.level, t.at),
    index("app_events_name_at_idx").on(t.name, t.at),
    index("app_events_fingerprint_idx").on(t.fingerprint),
    index("app_events_request_idx").on(t.requestId),
    index("app_events_digest_idx").on(t.digest),
    index("app_events_user_idx").on(t.userId),
  ],
);

/** One row per distinct error. A new or returning one triggers an alert email (at most hourly). */
export const errorGroups = pgTable(
  "error_groups",
  {
    fingerprint: text("fingerprint").primaryKey(),
    source: text("source").$type<EventSource>().notNull(),
    name: text("name").notNull(),
    message: text("message"),
    route: text("route"),
    firstSeen: tz("first_seen").notNull().defaultNow(),
    lastSeen: tz("last_seen").notNull().defaultNow(),
    count: integer("count").notNull().default(1),
    lastRelease: text("last_release"),
    /** open → resolved (reopens if it happens again) or muted (stays quiet). */
    status: text("status").$type<"open" | "resolved" | "muted">().notNull().default("open"),
    statusChangedAt: tz("status_changed_at"),
    statusChangedBy: text("status_changed_by"),
    /** Set when admins were emailed about it; cleared when it reopens. */
    notifiedAt: tz("notified_at"),
  },
  (t) => [index("error_groups_last_seen_idx").on(t.lastSeen)],
);

export type AppEvent = typeof appEvents.$inferSelect;
export type ErrorGroup = typeof errorGroups.$inferSelect;

// ---------- marketing ----------

/**
 * An ad campaign, registered in the back office (Marketing). Its utm_campaign value ties visits and sign-ups to it:
 * every ad link carries it. Spend is entered by hand from the ad platforms' dashboards.
 */
export const campaigns = pgTable("campaigns", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  /** The utm_campaign value in every ad link, e.g. "2026-12-investors-test". Lowercase letters, digits, - _ . */
  utmCampaign: text("utm_campaign").notNull().unique(),
  /** Landing page audience the ads point to (src/marketing/ads), e.g. "investors". */
  audience: text("audience").notNull(),
  startsOn: date("starts_on", { mode: "string" }).notNull(),
  /** Inclusive. Null = open-ended. */
  endsOn: date("ends_on", { mode: "string" }),
  budgetCents: integer("budget_cents").notNull().default(0),
  currency: text("currency").notNull().default("USD"),
  notes: text("notes"),
  createdAt: tz("created_at").notNull().defaultNow(),
  createdBy: text("created_by"),
});

/** One ad (or placement) of a campaign: its own utm_content value, platform and landing design. */
export const campaignAds = pgTable(
  "campaign_ads",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    campaignId: uuid("campaign_id")
      .notNull()
      .references(() => campaigns.id, { onDelete: "cascade" }),
    /** utm_source: the platform, e.g. reddit, google, meta, or a newsletter's name. */
    source: text("source").notNull(),
    /** utm_content: unique within the campaign, e.g. "reddit-b-personalfinance". */
    content: text("content").notNull(),
    /** Landing page design (variant id), e.g. "b". */
    variant: text("variant").notNull(),
    /** Free text: targeting, headline, where it runs. */
    label: text("label"),
    paused: boolean("paused").notNull().default(false),
    createdAt: tz("created_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("campaign_ads_content_idx").on(t.campaignId, t.content)],
);

/** Money spent, entered by hand (usually weekly, per ad or per platform). */
export const campaignSpend = pgTable(
  "campaign_spend",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    campaignId: uuid("campaign_id")
      .notNull()
      .references(() => campaigns.id, { onDelete: "cascade" }),
    /** The ad it was spent on, or null when only the platform total is known. */
    adId: uuid("ad_id").references(() => campaignAds.id, { onDelete: "set null" }),
    /** Platform (utm_source); copied from the ad when there is one. */
    source: text("source").notNull(),
    /** Last day of the period the amount covers. */
    spentOn: date("spent_on", { mode: "string" }).notNull(),
    amountCents: integer("amount_cents").notNull(),
    note: text("note"),
    createdAt: tz("created_at").notNull().defaultNow(),
    createdBy: text("created_by"),
  },
  (t) => [index("campaign_spend_campaign_idx").on(t.campaignId)],
);

/**
 * Anonymous landing-page visit counts per day and tracking link: no cookies, IP addresses or user ids. Written by
 * /api/visit (a beacon from the /for pages). Empty strings mean "not in the link".
 */
export const landingVisits = pgTable(
  "landing_visits",
  {
    day: date("day", { mode: "string" }).notNull(),
    audience: text("audience").notNull(),
    variant: text("variant").notNull(),
    source: text("source").notNull().default(""),
    medium: text("medium").notNull().default(""),
    campaign: text("campaign").notNull().default(""),
    content: text("content").notNull().default(""),
    count: integer("count").notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.day, t.audience, t.variant, t.source, t.medium, t.campaign, t.content] }),
    index("landing_visits_campaign_idx").on(t.campaign, t.day),
  ],
);

export type Campaign = typeof campaigns.$inferSelect;
export type CampaignAd = typeof campaignAds.$inferSelect;
export type CampaignSpend = typeof campaignSpend.$inferSelect;
