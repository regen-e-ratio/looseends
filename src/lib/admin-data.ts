import "server-only";
import { getTableColumns, type Column } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import { schema } from "@/db";

/**
 * The back office's view of the database: which tables can be browsed, which columns can be edited, and which
 * must never be shown (encrypted contents, token hashes). Edits are parsed and checked against each column's type.
 */
export type TableConf = {
  table: PgTable;
  label: string;
  description: string;
  /** Property name of the single-column primary key, or null (composite keys: browse only). */
  pk: string | null;
  orderBy: string;
  /** Columns that can be changed from the row page. */
  editable: string[];
  /** Rows can be deleted from the row page. */
  deletable: boolean;
  /** Encrypted columns: never decrypted here; shown as "encrypted". */
  encrypted?: string[];
  /** Token hashes: shown shortened, never editable. */
  secret?: string[];
  /** Allowed values for text columns that hold a fixed set. */
  options?: Record<string, readonly string[]>;
};

const BILLING = ["none", "active", "trialing", "past_due", "paused", "canceled"] as const;

export const TABLES: Record<string, TableConf> = {
  users: {
    table: schema.users,
    label: "Users",
    description: "Accounts, release switch state and subscription.",
    pk: "id",
    orderBy: "createdAt",
    editable: [
      "email",
      "name",
      "signupSource",
      "signupCampaign",
      "onboardedAt",
      "switchEnabled",
      "switchMode",
      "switchStatus",
      "checkInIntervalDays",
      "gracePeriodDays",
      "lastCheckInAt",
      "warningStartedAt",
      "lastReminderAt",
      "triggeredAt",
      "claimRecipientId",
      "billingStatus",
      "billingCustomerId",
      "billingSubscriptionId",
      "billingPeriodEndsAt",
      "billingCancelsAt",
      "billingUpdatedAt",
      "renewalReminderFor",
    ],
    deletable: false, // from the user page, which cancels the subscription first
    encrypted: ["checkInToken"],
    options: { switchMode: ["checkin", "claim"], switchStatus: ["active", "warning", "triggered"], billingStatus: BILLING },
  },
  recipients: {
    table: schema.recipients,
    label: "Trusted contacts",
    description: "Each user's contacts and the state of their links.",
    pk: "id",
    orderBy: "createdAt",
    editable: ["name", "email", "notifiedAt", "claimLinkSentAt", "releaseAttemptAt", "releasedAt"],
    deletable: true,
    encrypted: ["personalMessage"],
    secret: ["accessTokenHash", "claimTokenHash"],
  },
  items: {
    table: schema.items,
    label: "Vault items",
    description: "Item contents are encrypted and are not shown here.",
    pk: "id",
    orderBy: "updatedAt",
    editable: ["shareWithAll"],
    deletable: true,
    encrypted: ["payload"],
  },
  item_recipients: {
    table: schema.itemRecipients,
    label: "Item sharing",
    description: "Which contacts an item is shared with (when not shared with everyone).",
    pk: null,
    orderBy: "itemId",
    editable: [],
    deletable: false,
  },
  sessions: {
    table: schema.sessions,
    label: "Sessions",
    description: "Signed-in browsers. Deleting one signs that browser out.",
    pk: "tokenHash",
    orderBy: "createdAt",
    editable: [],
    deletable: true,
    secret: ["tokenHash"],
  },
  login_tokens: {
    table: schema.loginTokens,
    label: "Sign-in links",
    description: "Magic links sent in the last day.",
    pk: "tokenHash",
    orderBy: "createdAt",
    editable: [],
    deletable: true,
    secret: ["tokenHash"],
  },
  user_identities: {
    table: schema.userIdentities,
    label: "Sign-in methods",
    description: "The verified email addresses and phone numbers each account can sign in with. The primary address is also users.email.",
    pk: "id",
    orderBy: "createdAt",
    editable: [],
    deletable: true,
  },
  email_verifications: {
    table: schema.emailVerifications,
    label: "Email confirmations",
    description: "Links sent to confirm an address someone added to their account (kept a day after they expire).",
    pk: "tokenHash",
    orderBy: "createdAt",
    editable: [],
    deletable: true,
    secret: ["tokenHash"],
  },
  phone_codes: {
    table: schema.phoneCodes,
    label: "Phone codes",
    description: "WhatsApp sign-in and confirmation codes from the last day. Only a hash of each code is kept.",
    pk: "id",
    orderBy: "createdAt",
    editable: [],
    deletable: true,
    secret: ["codeHash"],
  },
  email_log: {
    table: schema.emailLog,
    label: "Email log",
    description: "Every email sent (also under Emails, with the message).",
    pk: "id",
    orderBy: "createdAt",
    editable: [],
    deletable: true,
    encrypted: ["html", "text"],
  },
  billing_events: {
    table: schema.billingEvents,
    label: "Paddle events",
    description: "Verified webhooks from Paddle (also under Payments).",
    pk: "id",
    orderBy: "receivedAt",
    editable: [],
    deletable: false,
  },
  rate_limits: {
    table: schema.rateLimits,
    label: "Rate limits",
    description: "Counters behind the sign-in, email and claim limits.",
    pk: null,
    orderBy: "windowStart",
    editable: [],
    deletable: false,
  },
  job_leases: {
    table: schema.jobLeases,
    label: "Job locks",
    description: "Stops the daily check from running twice at once.",
    pk: "name",
    orderBy: "lockedUntil",
    editable: ["lockedUntil"],
    deletable: true,
  },
  admin_audit: {
    table: schema.adminAudit,
    label: "Audit log",
    description: "Every change made in the back office. Read-only.",
    pk: "id",
    orderBy: "at",
    editable: [],
    deletable: false,
  },
  app_events: {
    table: schema.appEvents,
    label: "Events",
    description: "The event log: errors, warnings, daily-job runs, browser reports (see Logs). Read-only.",
    pk: "id",
    orderBy: "at",
    editable: [],
    deletable: false,
  },
  error_groups: {
    table: schema.errorGroups,
    label: "Error groups",
    description: "One row per distinct error (see Errors, where they can be resolved or muted).",
    pk: "fingerprint",
    orderBy: "lastSeen",
    editable: [],
    deletable: false,
  },
  campaigns: {
    table: schema.campaigns,
    label: "Campaigns",
    description: "Ad campaigns (managed on the Marketing pages, where every change is audited). Read-only here.",
    pk: "id",
    orderBy: "startsOn",
    editable: [],
    deletable: false,
  },
  campaign_ads: {
    table: schema.campaignAds,
    label: "Campaign ads",
    description: "One row per ad of a campaign: its utm_content, platform and landing design. Read-only here.",
    pk: "id",
    orderBy: "createdAt",
    editable: [],
    deletable: false,
  },
  campaign_spend: {
    table: schema.campaignSpend,
    label: "Campaign spend",
    description: "Money spent on ads, entered by hand on a campaign's page. Read-only here.",
    pk: "id",
    orderBy: "spentOn",
    editable: [],
    deletable: false,
  },
  landing_visits: {
    table: schema.landingVisits,
    label: "Landing visits",
    description: "Anonymous daily visit counts per landing page, design and tracking link. Read-only.",
    pk: null,
    orderBy: "day",
    editable: [],
    deletable: false,
  },
};

export function tableConf(name: string): TableConf | null {
  return Object.hasOwn(TABLES, name) ? TABLES[name] : null;
}

export function columnsOf(conf: TableConf): [string, Column][] {
  return Object.entries(getTableColumns(conf.table)) as [string, Column][];
}

export type ColumnKind = "text" | "bool" | "int" | "time" | "uuid" | "json";

export function kindOf(col: Column): ColumnKind {
  switch (col.columnType) {
    case "PgBoolean":
      return "bool";
    case "PgInteger":
      return "int";
    case "PgTimestamp":
      return "time";
    case "PgUUID":
      return "uuid";
    case "PgJsonb":
      return "json";
    default:
      return "text";
  }
}

/** Shows a stored value in the back office, hiding what must stay hidden. */
export function display(conf: TableConf, key: string, value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (conf.encrypted?.includes(key)) return "encrypted";
  if (conf.secret?.includes(key)) return `${String(value).slice(0, 10)}…`;
  if (value instanceof Date) return value.toISOString().replace(".000Z", "Z");
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

/** The value to put in an edit field (timestamps in full ISO form, so an untouched one is saved unchanged). */
export function inputValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class InvalidValue extends Error {}

/** Parses one submitted field for a column. Throws InvalidValue with a readable message. */
export function parseValue(conf: TableConf, key: string, col: Column, raw: string | null, isNull: boolean): unknown {
  const label = col.name;
  if (isNull) {
    if (col.notNull) throw new InvalidValue(`${label} can't be empty.`);
    return null;
  }
  const kind = kindOf(col);
  if (kind === "bool") return raw === "on" || raw === "true";
  const v = (raw ?? "").trim();
  if (kind === "int") {
    if (!/^-?\d+$/.test(v)) throw new InvalidValue(`${label} must be a whole number.`);
    return Number(v);
  }
  if (kind === "time") {
    if (!v) {
      if (col.notNull) throw new InvalidValue(`${label} can't be empty.`);
      return null;
    }
    const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(v) ? v : `${v}Z`);
    if (Number.isNaN(d.getTime())) throw new InvalidValue(`${label} must be a date and time (UTC), like 2026-12-08T09:30:00.`);
    return d;
  }
  if (kind === "uuid") {
    if (!v && !col.notNull) return null;
    if (!UUID.test(v)) throw new InvalidValue(`${label} must be an id (uuid).`);
    return v.toLowerCase();
  }
  if (kind === "json") {
    try {
      return JSON.parse(v);
    } catch {
      throw new InvalidValue(`${label} must be valid JSON.`);
    }
  }
  const allowed = conf.options?.[key];
  if (allowed && !allowed.includes(v)) throw new InvalidValue(`${label} must be one of: ${allowed.join(", ")}.`);
  if (key === "email") {
    const email = v.toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new InvalidValue("email must be a valid address.");
    return email;
  }
  if (!v && !col.notNull) return null;
  if (!v) throw new InvalidValue(`${label} can't be empty.`);
  return v;
}
