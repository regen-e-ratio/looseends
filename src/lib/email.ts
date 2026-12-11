import "server-only";
import nodemailer from "nodemailer";
import { APP_NAME, PLAN, SUPPORT_EMAIL, appUrl, serviceUrl } from "./config";
import { db, schema } from "@/db";
import { encrypt } from "./crypto";
import { log } from "./log";
import { spendEmail, type Sender } from "./budget";
import type { Pool } from "./budget-rules";

export type EmailKind =
  | "login"
  | "reminder"
  | "release"
  | "released_notice"
  | "contact_added"
  | "claim_invite"
  | "claim_pending"
  | "claim_rejected"
  | "error_alert"
  | "daily_digest"
  | "renewal_reminder"
  | "email_verification"
  | "security_notice"
  | "limit_alert";

export type Email = { kind: EmailKind; to: string; subject: string; html: string; text: string; replyTo?: string };

/** Sender is always shown as APP_NAME; EMAIL_FROM may be "Name <addr>" or a bare address. */
function from(): string {
  const raw = process.env.EMAIL_FROM || "onboarding@resend.dev";
  const address = raw.match(/<([^>]+)>/)?.[1] ?? raw.trim();
  return `${APP_NAME.replace(/["<>]/g, "")} <${address}>`;
}

export function emailProvider(): "resend" | "smtp" | "console" {
  if (process.env.RESEND_API_KEY) return "resend";
  if (process.env.SMTP_HOST) return "smtp";
  return "console";
}

/**
 * Removes the secrets from links (sign-in, check-in, claim and access links), so a stored copy of an email can
 * never be used to sign in or open a vault.
 */
export function redactLinks(s: string): string {
  return s
    .replace(/(\/(?:access|claim)\/)[A-Za-z0-9_~.%-]+/g, "$1[redacted]")
    .replace(/([?&](?:token|t)=)[^&\s"'<]+/g, "$1[redacted]");
}

/** Keeps a redacted, encrypted copy for the back office. Logging must never stop an email from going out. */
async function logEmail(
  email: Email,
  provider: string,
  result: { status: "sent" | "failed" | "logged"; providerId?: string | null; error?: string },
) {
  try {
    await db.insert(schema.emailLog).values({
      to: email.to,
      subject: email.subject,
      kind: email.kind,
      status: result.status,
      provider,
      providerId: result.providerId ?? null,
      error: result.error?.slice(0, 2000) ?? null,
      html: encrypt(redactLinks(email.html)),
      text: encrypt(redactLinks(email.text)),
    });
  } catch (err) {
    console.error("email log failed", err);
  }
}

/**
 * Sends an email, after counting it against the daily budgets (budget.ts): throws OverBudget, before sending, when
 * it must not go out. `by` is the signed-in person who asked for it, for their personal limit; `pool` overrides the
 * kind's pool (a test reminder is a "reminder" that people trigger themselves).
 */
export async function sendEmail(input: Email, opts: { by?: Sender; pool?: Pool } = {}): Promise<void> {
  // Subjects and addresses must be one line: user-provided names end up in subjects (no header injection).
  const email = { ...input, to: input.to.replace(/[\r\n]/g, ""), subject: input.subject.replace(/[\r\n\t]+/g, " ") };
  await spendEmail(email.kind, opts);
  const provider = emailProvider();
  try {
    const providerId = await deliver(email, provider);
    await logEmail(email, provider, { status: provider === "console" ? "logged" : "sent", providerId });
  } catch (err) {
    await logEmail(email, provider, { status: "failed", error: err instanceof Error ? err.message : String(err) });
    // Alert emails are left out so a broken provider can't feed the alerts that report it.
    if (email.kind !== "error_alert") log({ level: "error", source: "email", name: "email.failed", error: err, details: { kind: email.kind, provider } });
    throw err;
  }
}

const resendApi = () => serviceUrl("RESEND", "https://api.resend.com");

/** Sends through the configured provider. Returns the provider's message id when there is one. */
async function deliver(email: Email, provider: ReturnType<typeof emailProvider>): Promise<string | null> {
  if (provider === "resend") {
    const res = await fetch(`${resendApi()}/emails`, {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: from(),
        to: [email.to],
        subject: email.subject,
        html: email.html,
        text: email.text,
        ...(email.replyTo ? { reply_to: email.replyTo } : {}),
      }),
    });
    if (!res.ok) throw new Error(`Resend error ${res.status}: ${await res.text()}`);
    const body = (await res.json().catch(() => null)) as { id?: unknown } | null;
    return typeof body?.id === "string" ? body.id : null;
  }
  if (provider === "smtp") {
    const port = Number(process.env.SMTP_PORT || 465);
    const transport = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port,
      secure: port === 465,
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
    });
    const info = await transport.sendMail({ from: from(), to: email.to, subject: email.subject, html: email.html, text: email.text, replyTo: email.replyTo });
    return info.messageId ?? null;
  }
  if (process.env.VERCEL_ENV === "production") {
    throw new Error("No email provider configured. Set RESEND_API_KEY (or SMTP_*) in Vercel.");
  }
  console.log(`\n📧 [dev email] to=${email.to} subject=${JSON.stringify(email.subject)}\n${email.text}\n`);
  return null;
}

/** Resend's latest delivery event for a message (delivered, bounced, opened…). Needs a full-access API key. */
export async function resendDeliveryStatus(id: string): Promise<string> {
  if (!process.env.RESEND_API_KEY) return "Resend is not configured";
  const res = await fetch(`${resendApi()}/emails/${encodeURIComponent(id)}`, {
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}` },
    cache: "no-store",
  });
  if (!res.ok) return res.status === 401 || res.status === 403 ? "Unavailable (the API key can only send)" : `Unavailable (Resend ${res.status})`;
  const body = (await res.json().catch(() => null)) as { last_event?: unknown } | null;
  return typeof body?.last_event === "string" ? body.last_event : "unknown";
}

// ---------- templates ----------

export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** Minimal, client-safe HTML layout. `body` must already be escaped HTML. */
function layout(body: string): string {
  return `<!doctype html><html><body style="margin:0;background:#f5f5f4;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1c1917">
<table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px">
<table width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#fff;border-radius:12px;padding:32px">
<tr><td style="font-size:15px;line-height:1.6">
<div style="font-weight:600;font-size:18px;margin-bottom:24px;color:#0f766e">${esc(APP_NAME)}</div>
${body}
</td></tr></table>
<div style="font-size:12px;color:#78716c;margin-top:16px">${esc(APP_NAME)} · ${esc(appUrl())}</div>
</td></tr></table></body></html>`;
}

function button(href: string, label: string): string {
  return `<p style="margin:28px 0"><a href="${esc(href)}" style="background:#0f766e;color:#fff;text-decoration:none;padding:12px 20px;border-radius:8px;font-weight:600;display:inline-block">${esc(label)}</a></p>
<p style="font-size:13px;color:#78716c">Or paste this link into your browser:<br><span style="word-break:break-all">${esc(href)}</span></p>`;
}

const p = (s: string) => `<p>${s}</p>`;

/** The privacy information owed to people who never signed up (GDPR Article 14): in every email to a trusted contact. */
function contactNotice(ownerName: string): { html: string; text: string } {
  const privacy = `${appUrl()}/privacy`;
  return {
    html: p(
      `<span style="font-size:12px;color:#78716c">You're receiving this because ${esc(ownerName)} added you as a trusted contact on ${esc(APP_NAME)}. We use your name and email address only for this. How we handle them, and your rights: <a href="${esc(privacy)}" style="color:#78716c">${esc(privacy)}</a>. To stop hearing from us, write to ${esc(SUPPORT_EMAIL)}.</span>`,
    ),
    text: `\n\n--\nYou're receiving this because ${ownerName} added you as a trusted contact on ${APP_NAME}. We use your name and email address only for this. How we handle them, and your rights: ${privacy}. To stop hearing from us, write to ${SUPPORT_EMAIL}.`,
  };
}

export function loginEmail(to: string, link: string): Email {
  return {
    kind: "login",
    to,
    subject: `Your ${APP_NAME} sign-in link`,
    html: layout(
      p("Click the button below to sign in. The link expires in 20 minutes and can be used once.") +
        button(link, "Sign in") +
        p(`<span style="font-size:13px;color:#78716c">If you didn't request this, you can ignore this email.</span>`),
    ),
    text: `Sign in to ${APP_NAME}: ${link}\n\nThe link expires in 20 minutes. If you didn't request it, ignore this email.`,
  };
}

/** Sent to an address someone wants to add to their account. It is only added once confirmed while signed in. */
export function emailVerificationEmail(opts: { to: string; accountEmail: string; link: string }): Email {
  return {
    kind: "email_verification",
    to: opts.to,
    subject: `Confirm your email address for ${APP_NAME}`,
    html: layout(
      p(`Someone signed in to the ${esc(APP_NAME)} account of ${esc(opts.accountEmail)} asked to add this address as a way to sign in and to get check-in reminders.`) +
        p("If that was you, confirm it with the button below while signed in to that account. The link expires in 24 hours.") +
        button(opts.link, "Confirm this address") +
        p(`<span style="font-size:13px;color:#78716c">If you didn't ask for this, ignore this email: the address won't be added.</span>`),
    ),
    text: `Someone signed in to the ${APP_NAME} account of ${opts.accountEmail} asked to add this address as a way to sign in and to get check-in reminders.\n\nIf that was you, confirm it while signed in to that account (the link expires in 24 hours):\n${opts.link}\n\nIf you didn't ask for this, ignore this email: the address won't be added.`,
  };
}

/** Sent to every address on an account when its sign-in methods change, so an unexpected change is noticed. */
export function securityNoticeEmail(opts: { to: string; name: string | null; change: string }): Email {
  const link = `${appUrl()}/settings`;
  return {
    kind: "security_notice",
    to: opts.to,
    subject: `Your ${APP_NAME} sign-in methods changed`,
    html: layout(
      p(`Hi ${esc(opts.name || "there")},`) +
        p(esc(opts.change)) +
        p(`If this was you, there's nothing to do. If it wasn't, sign in, check your sign-in methods in Settings and write to ${esc(SUPPORT_EMAIL)}.`) +
        button(link, "Review my sign-in methods"),
    ),
    text: `Hi ${opts.name || "there"},\n\n${opts.change}\n\nIf this was you, there's nothing to do. If it wasn't, sign in, check your sign-in methods in Settings (${link}) and write to ${SUPPORT_EMAIL}.`,
  };
}

export function reminderEmail(opts: {
  to: string;
  name: string | null;
  link: string;
  releaseDate: Date;
  recipientCount: number;
  test?: boolean;
}): Email {
  const date = opts.releaseDate.toUTCString().replace(/ \d\d:\d\d:\d\d GMT$/, "");
  const who = `${opts.recipientCount} trusted contact${opts.recipientCount === 1 ? "" : "s"}`;
  return {
    kind: "reminder",
    to: opts.to,
    subject: `${opts.test ? "[Test] " : ""}Please confirm you're OK — ${APP_NAME} check-in`,
    html: layout(
      p(`Hi ${esc(opts.name || "there")},`) +
        p(`It's time for your regular ${esc(APP_NAME)} check-in. Please confirm you're OK by clicking the button below.`) +
        p(`<strong>If we don't hear from you by ${esc(date)}, your vault will be released to ${esc(who)}.</strong>`) +
        button(opts.link, "I'm OK — reset my timer"),
    ),
    text: `Hi ${opts.name || "there"},\n\nIt's time for your ${APP_NAME} check-in. Confirm you're OK here: ${opts.link}\n\nIf we don't hear from you by ${date}, your vault will be released to ${who}.`,
  };
}

/** Why the vault was released, in words a recipient understands. */
function releaseReason(mode: "checkin" | "claim", ownerName: string): string {
  return mode === "claim"
    ? `A trusted contact asked for access, and ${ownerName} did not respond within the waiting period they set`
    : `${ownerName} has not responded to repeated check-in reminders`;
}

export function releaseEmail(opts: {
  to: string;
  recipientName: string;
  ownerName: string;
  ownerEmail: string;
  link: string;
  mode: "checkin" | "claim";
}): Email {
  const reason = releaseReason(opts.mode, opts.ownerName);
  return {
    kind: "release",
    to: opts.to,
    subject: `${opts.ownerName} left important information for you`,
    html: layout(
      p(`Dear ${esc(opts.recipientName)},`) +
        p(
          `${esc(opts.ownerName)} (${esc(opts.ownerEmail)}) used ${esc(APP_NAME)} to leave you important information — such as accounts, subscriptions and personal messages — to be shared if they could no longer check in.`,
        ) +
        p(`${esc(reason)}, so this information is now available to you.`) +
        button(opts.link, "View the information") +
        p(`<span style="font-size:13px;color:#78716c">This link is personal to you — please don't forward it. We're sorry if this message reaches you at a difficult time.</span>`) +
        contactNotice(opts.ownerName).html,
    ),
    text: `Dear ${opts.recipientName},\n\n${opts.ownerName} (${opts.ownerEmail}) used ${APP_NAME} to leave you important information to be shared if they could no longer check in. ${reason}, so it is now available to you:\n\n${opts.link}\n\nThis link is personal to you — please don't forward it.${contactNotice(opts.ownerName).text}`,
  };
}

export function releasedNoticeEmail(opts: { to: string; count: number; mode: "checkin" | "claim" }): Email {
  const link = `${appUrl()}/login`;
  const why =
    opts.mode === "claim"
      ? "A trusted contact asked for access and you didn't reject it in time"
      : "You didn't respond to your check-in reminders";
  return {
    kind: "released_notice",
    to: opts.to,
    subject: `Your ${APP_NAME} vault has been released`,
    html: layout(
      p(`${why}, so your vault was released to ${opts.count} trusted contact(s).`) +
        p(`If this was a mistake, sign in to revoke their access and reset your timer.`) +
        button(link, "Sign in"),
    ),
    text: `${why}, so your ${APP_NAME} vault was released to ${opts.count} trusted contact(s). If this was a mistake, sign in to revoke access: ${link}`,
  };
}

/** Sent about 30 days before each yearly renewal (California's automatic-renewal law, the UK's subscription rules). */
export function renewalReminderEmail(opts: { to: string; name: string | null; renewsOn: Date }): Email {
  const date = fmtDate(opts.renewsOn);
  const link = `${appUrl()}/settings`;
  return {
    kind: "renewal_reminder",
    to: opts.to,
    subject: `Your ${APP_NAME} subscription renews on ${date}`,
    html: layout(
      p(`Hi ${esc(opts.name || "there")},`) +
        p(`Your yearly ${esc(APP_NAME)} subscription renews automatically on <strong>${esc(date)}</strong>, at the yearly price shown on your last receipt (${esc(PLAN.usd)} or ${esc(PLAN.eur)} a year, plus any tax, unless we told you of a change).`) +
        p(`You don't need to do anything to keep your release switch running. If you'd rather stop, cancel any time before that date in Settings → Manage subscription: your subscription then runs until ${esc(date)} and you won't be charged again.`) +
        button(link, "Manage my subscription") +
        p(`<span style="font-size:13px;color:#78716c">Changed your mind after renewing? You can get a full refund within ${PLAN.refundDays} days of the payment.</span>`),
    ),
    text: `Your yearly ${APP_NAME} subscription renews automatically on ${date}, at the yearly price on your last receipt (${PLAN.usd} or ${PLAN.eur} a year, plus any tax, unless we told you of a change). To stop, cancel before then in Settings → Manage subscription: ${link}\nFull refund within ${PLAN.refundDays} days of any payment.`,
  };
}

export function contactAddedEmail(opts: { to: string; recipientName: string; ownerName: string; ownerEmail: string }): Email {
  return {
    kind: "contact_added",
    to: opts.to,
    subject: `${opts.ownerName} named you as a trusted contact`,
    html: layout(
      p(`Hi ${esc(opts.recipientName)},`) +
        p(
          `${esc(opts.ownerName)} (${esc(opts.ownerEmail)}) has named you as a trusted contact on ${esc(APP_NAME)}. They are keeping a record of important information — like accounts and subscriptions — that should reach you if something happens to them.`,
        ) +
        p(`<strong>You don't need to do anything now.</strong> If ${esc(opts.ownerName)} ever stops responding to regular check-ins, you'll receive an email from us with a private link. Please make sure emails from this address don't go to spam.`) +
        contactNotice(opts.ownerName).html,
    ),
    text: `Hi ${opts.recipientName},\n\n${opts.ownerName} (${opts.ownerEmail}) has named you as a trusted contact on ${APP_NAME}. You don't need to do anything now. If they ever stop responding to regular check-ins, you'll receive an email from us with a private link.${contactNotice(opts.ownerName).text}`,
  };
}

// ---------- claim mode ----------

function fmtDate(d: Date): string {
  return d.toUTCString().replace(/ \d\d:\d\d:\d\d GMT$/, "");
}

/** Sent to each trusted contact when the owner uses claim mode: their personal "request access" link. */
export function claimInviteEmail(opts: { to: string; recipientName: string; ownerName: string; ownerEmail: string; link: string; waitDays: number }): Email {
  return {
    kind: "claim_invite",
    to: opts.to,
    subject: `${opts.ownerName} named you as a trusted contact`,
    html: layout(
      p(`Hi ${esc(opts.recipientName)},`) +
        p(
          `${esc(opts.ownerName)} (${esc(opts.ownerEmail)}) has named you as a trusted contact on ${esc(APP_NAME)}. They keep a private record of important information — accounts, subscriptions, personal messages — meant for you if something happens to them.`,
        ) +
        p(`<strong>You don't need to do anything now.</strong> Please keep this email. If something ever happens to ${esc(opts.ownerName)}, use the button below to request access.`) +
        button(opts.link, "Request access") +
        p(
          `<span style="font-size:13px;color:#78716c">When you request access, ${esc(opts.ownerName)} is notified and has ${opts.waitDays} days to respond. If they don't, the information is released to you and their other trusted contacts. This link is personal — please don't share it.</span>`,
        ) +
        contactNotice(opts.ownerName).html,
    ),
    text: `Hi ${opts.recipientName},\n\n${opts.ownerName} (${opts.ownerEmail}) has named you as a trusted contact on ${APP_NAME}. You don't need to do anything now — please keep this email.\n\nIf something ever happens to ${opts.ownerName}, request access here:\n${opts.link}\n\n${opts.ownerName} will be notified and has ${opts.waitDays} days to respond. If they don't, the information is released to you and their other trusted contacts. This link is personal — please don't share it.${contactNotice(opts.ownerName).text}`,
  };
}

/** Sent to the owner when a contact requests access (and as reminders while it's pending). */
export function claimPendingEmail(opts: { to: string; name: string | null; claimantName: string; link: string; releaseDate: Date; reminder?: boolean }): Email {
  const date = fmtDate(opts.releaseDate);
  return {
    kind: "claim_pending",
    to: opts.to,
    subject: `${opts.reminder ? "Reminder: " : ""}${opts.claimantName} requested access to your ${APP_NAME} vault`,
    html: layout(
      p(`Hi ${esc(opts.name || "there")},`) +
        p(`${esc(opts.claimantName)} has requested access to your ${esc(APP_NAME)} vault, which usually means they believe something has happened to you.`) +
        p(`<strong>If you're OK, reject the request with the button below. Otherwise your vault will be released to your trusted contacts on ${esc(date)}.</strong>`) +
        button(opts.link, "I'm OK — reject this request") +
        p(`<span style="font-size:13px;color:#78716c">${esc(opts.claimantName)} will be told you responded. If you didn't expect this, you can also remove them as a trusted contact after signing in.</span>`),
    ),
    text: `Hi ${opts.name || "there"},\n\n${opts.claimantName} has requested access to your ${APP_NAME} vault.\n\nIf you're OK, reject the request here: ${opts.link}\n\nOtherwise your vault will be released to your trusted contacts on ${date}.`,
  };
}

/** Sent to the contact whose request the owner rejected. */
export function claimRejectedEmail(opts: { to: string; recipientName: string; ownerName: string }): Email {
  return {
    kind: "claim_rejected",
    to: opts.to,
    subject: `${opts.ownerName} responded to your request`,
    html: layout(
      p(`Hi ${esc(opts.recipientName)},`) +
        p(`${esc(opts.ownerName)} confirmed they're OK, so your request for access was cancelled. Nothing has been shared.`) +
        p(`Your personal link keeps working if you ever need it again.`) +
        contactNotice(opts.ownerName).html,
    ),
    text: `Hi ${opts.recipientName},\n\n${opts.ownerName} confirmed they're OK, so your request for access was cancelled. Nothing has been shared. Your personal link keeps working if you ever need it again.${contactNotice(opts.ownerName).text}`,
  };
}

// ---------- back-office emails (to ADMIN_EMAILS only) ----------

export type AlertGroup = { fingerprint: string; source: string; name: string; message: string | null; route: string | null; count: number; reopened: boolean };

const small = (s: string) => `<span style="font-size:13px;color:#78716c">${s}</span>`;
const mono = (s: string) => `<code style="font-size:13px;word-break:break-word">${esc(s)}</code>`;

function groupList(groups: AlertGroup[]): string {
  return `<ul style="padding-left:18px">${groups
    .map(
      (g) =>
        `<li style="margin-bottom:10px"><a href="${esc(`${appUrl()}/admin/errors/${g.fingerprint}`)}" style="color:#0f766e">${esc(g.name)}</a>${g.reopened ? " (came back)" : ""} · ${esc(g.source)}${g.route ? ` · ${esc(g.route)}` : ""}<br>${mono(g.message ?? "(no message)")}<br>${small(`${g.count}×`)}</li>`,
    )
    .join("")}</ul>`;
}

export function errorAlertEmail(opts: { to: string; groups: AlertGroup[] }): Email {
  const n = opts.groups.length;
  const title = n === 1 ? "A new error" : `${n} new errors`;
  return {
    kind: "error_alert",
    to: opts.to,
    subject: `[${APP_NAME}] ${title}: ${opts.groups[0].name}`,
    html: layout(
      p(`<strong>${title}</strong> in ${esc(APP_NAME)}.`) +
        groupList(opts.groups) +
        button(`${appUrl()}/admin/errors`, "Open the errors page") +
        p(small("At most one of these an hour; anything else shows up in the daily digest. Resolve or mute errors in the back office.")),
    ),
    text: `${title} in ${APP_NAME}:\n\n${opts.groups.map((g) => `- ${g.name}${g.reopened ? " (came back)" : ""}: ${g.message ?? ""}\n  ${appUrl()}/admin/errors/${g.fingerprint}`).join("\n")}\n`,
  };
}

/** To the admins when a daily limit is 80% used or reached (budget.ts). */
export function limitAlertEmail(opts: { to: string; label: string; state: "nearly" | "reached"; count: number; limit: number; userId?: string; envVar?: string }): Email {
  const reached = opts.state === "reached";
  const link = opts.userId ? `${appUrl()}/admin/users/${opts.userId}` : `${appUrl()}/admin/system`;
  const what = opts.userId
    ? `One account reached its daily limit of ${opts.limit} emails. Further emails it asks for are refused until midnight UTC. If this looks like abuse, suspend the account from its page.`
    : reached
      ? `${opts.label}: the daily limit of ${opts.limit} is used up. More are refused until midnight UTC, so people may not get them. If this is real demand, raise the limit${opts.envVar ? ` (${opts.envVar} in Vercel)` : ""}; if it's abuse, the limit is doing its job.`
      : `${opts.label}: ${opts.count} of today's ${opts.limit} are used. At the limit, more are refused until midnight UTC.`;
  return {
    kind: "limit_alert",
    to: opts.to,
    subject: `[${APP_NAME}] ${opts.userId ? "An account hit its email limit" : `${opts.label}: ${reached ? "daily limit reached" : "80% of today's limit used"}`}`,
    html: layout(p(esc(what)) + button(link, opts.userId ? "Open the account" : "Open System") + p(small("At most one of these an hour for each limit. Today's numbers are on the System page."))),
    text: `${what}\n${link}\n`,
  };
}

export type Digest = {
  events: { error: number; warn: number };
  newErrors: AlertGroup[];
  topErrors: AlertGroup[];
  openErrors: number;
  cronRuns: { at: Date; ok: boolean; summary: string }[];
  emailsFailed: number;
  emailsSent: number;
  paymentProblems: number;
  signups: number;
  clientVitals: { name: string; p75: number; n: number }[];
  /** Ad campaigns, when one is running or campaign links brought visits (back office → Marketing). */
  marketing?: { running: number; visits: number; signups: number; activated: number };
  /** Yesterday's use of the daily limits (UTC day). */
  budgets?: { label: string; used: number; limit: number | null }[];
};

export function dailyDigestEmail(opts: { to: string; digest: Digest }): Email {
  const d = opts.digest;
  const problems = d.events.error > 0 || d.cronRuns.some((r) => !r.ok) || d.emailsFailed > 0 || d.paymentProblems > 0 || (d.budgets ?? []).some((b) => b.limit !== null && b.used > b.limit);
  const row = (k: string, v: string) => `<tr><td style="padding:3px 12px 3px 0;color:#57534e">${esc(k)}</td><td style="padding:3px 0;font-weight:600">${v}</td></tr>`;
  const runs = d.cronRuns.length
    ? d.cronRuns.map((r) => `${r.ok ? "✅" : "❌"} ${esc(r.at.toISOString().slice(0, 16).replace("T", " "))} UTC: ${esc(r.summary)}`).join("<br>")
    : "❌ none recorded in the last 24 hours";
  return {
    kind: "daily_digest",
    to: opts.to,
    subject: `[${APP_NAME}] Daily digest: ${problems ? "needs a look" : "all quiet"}`,
    html: layout(
      p(`<strong>The last 24 hours</strong>`) +
        `<table cellpadding="0" cellspacing="0" style="font-size:14px">${[
          row("Errors", String(d.events.error)),
          row("Warnings", String(d.events.warn)),
          row("Open error groups", String(d.openErrors)),
          row("Emails sent / failed", `${d.emailsSent} / ${d.emailsFailed}`),
          row("Payment webhook problems", String(d.paymentProblems)),
          row("Sign-ups", String(d.signups)),
          ...(d.marketing
            ? [row("Campaigns: visits / sign-ups / activated", `${d.marketing.visits} / ${d.marketing.signups} / ${d.marketing.activated} <a href="${appUrl()}/admin/marketing" style="color:#0f766e;font-weight:400">(${d.marketing.running} running)</a>`)]
            : []),
          ...d.clientVitals.map((v) => row(`${v.name} (p75, ${v.n} visits)`, v.name === "CLS" ? v.p75.toFixed(3) : `${Math.round(v.p75)} ms`)),
          ...(d.budgets ?? []).map((b) => row(`${b.label} (yesterday)`, `${b.used}${b.limit ? ` / ${b.limit}${b.used > b.limit ? " ⚠️ limit reached" : ""}` : ""}`)),
        ].join("")}</table>` +
        p(`<strong>Daily job</strong><br>${runs}`) +
        (d.newErrors.length ? p("<strong>New errors</strong>") + groupList(d.newErrors) : "") +
        (d.topErrors.length ? p("<strong>Most frequent errors</strong>") + groupList(d.topErrors) : "") +
        button(`${appUrl()}/admin/logs`, "Open the logs") +
        p(small("If this email stops arriving, the daily job isn't running.")),
    ),
    text: `${APP_NAME}, last 24 hours: ${d.events.error} errors, ${d.events.warn} warnings, ${d.openErrors} open error groups, emails ${d.emailsSent} sent / ${d.emailsFailed} failed, ${d.paymentProblems} payment problems, ${d.signups} sign-ups.${d.marketing ? ` Campaigns: ${d.marketing.visits} visits, ${d.marketing.signups} sign-ups, ${d.marketing.activated} activated.` : ""}\nDaily job: ${d.cronRuns.length ? d.cronRuns.map((r) => `${r.ok ? "ok" : "FAILED"} ${r.summary}`).join("; ") : "none recorded"}\n${appUrl()}/admin/logs\n`,
  };
}
