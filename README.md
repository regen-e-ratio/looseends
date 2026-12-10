# Loose Ends

**https://www.looseends.life** · *Tie up your loose ends.*

A private "dead man's switch" vault. People record their subscriptions, bank accounts, investments, insurance, online accounts and personal messages, and choose trusted contacts. If they stop answering periodic check-in emails, each contact receives a private link to exactly what was shared with them.

**Deploying for the first time? → see [SETUP.md](./SETUP.md).** · **Landing pages & ads → see [MARKETING.md](./MARKETING.md).**

## How it works

1. **Sign in**: passwordless. An account is its user id, reachable through several verified **sign-in methods** (`user_identities`, `src/lib/identities.ts`): up to 5 email addresses (magic links) and up to 2 phone numbers (a 6-digit code sent by WhatsApp, `src/lib/messaging.ts`). Signing up is by email, and signing up and signing in are the same flow. In Settings → Sign-in methods the owner adds an address (it's added only when its confirmation link is opened while signed in to the same account), adds a phone (type back the WhatsApp code), removes one, or picks the **primary** address (`users.email`: receipts, renewal reminders, the back-office admin check). Check-in reminders, claim notices and the released notice go to **every** email address on the account. Every change emails all the account's addresses. Phone sign-in is off in production until the `WHATSAPP_*` variables are set (SETUP.md).
   Accounts, the vault and contacts are **free**. A subscription (one plan, €39/$39 a year, Paddle checkout at `/subscribe`) is only needed to **turn the release switch on**.
   New subscribers then go through **onboarding** (`/onboarding`), until they finish or skip it (`users.onboarded_at`). It has 3 phases: (1) name, a message and one-tap subscriptions, plus audience-specific suggestions for people who arrived from an ad (`src/lib/onboarding.ts`); (2) trusted contacts, with no emails sent yet; (3) choose email check-ins or contacts claim, which switches it on and sends the matching emails. Progress is derived from saved data, so a reload resumes at the right phase.
2. **Vault**: items of 8 kinds (subscription, bank, investment, crypto wallet, insurance, online account, other, message). Each item is just a name, one "how to find it" field (account email, last digits, policy number…) and free-text notes, with an ideas tooltip (`src/lib/items.ts`). Contents are encrypted with AES-256-GCM before being stored.
   Everything is seen, added and edited on **one page**, `/vault`. The selection lives in the URL (`?item=<id>` / `?new=<kind>`), so switching is instant and back/forward work. The dashboard shows a compact overview.
3. **Trusted contacts**: name, email, optional personal message (also encrypted). Each item is shared with *everyone* or *selected contacts*.
4. **Release switch**: the owner picks one of two modes (never both), in Check-in & settings:
   - **Email check-ins** (`checkin`): every N days (7–180) the owner must check in. Overdue → status `warning` and reminders every 1–3 days for the grace period (3–30 days) → `triggered`: each contact gets an email with a personal `/access/<token>` link, and the owner gets a notice.
   - **Trusted contacts claim** (`claim`): no scheduled emails. Each contact is emailed a personal `/claim/<token>` link. Requesting access sets status `warning` and emails the owner (with reminders). If the owner doesn't reject within the grace period (at least 7 days in this mode: `CLAIM_MIN_GRACE_DAYS`), the vault is released to all contacts. One claim at a time; rejecting tells the contact.
   - **Automatic check-in**: any signed-in visit counts (at most once an hour). In check-in mode it resets the timer and stops reminders. In claim mode it never cancels a pending claim (someone could be using the owner's signed-in device); the owner must press "I'm OK — reject".
   - After a release, the owner can sign in and **revoke & reset**, which invalidates all access links.
5. A daily Vercel Cron (`vercel.json`) calls `/api/cron/check-switches` (protected by `CRON_SECRET`).
6. **Billing** (`src/lib/billing.ts`, rules in `billing-rules.ts`, unit-tested). Paddle is the merchant of record: it charges customers and handles EU VAT, US sales tax, invoices and refunds.
   - Turning the switch on (settings, or onboarding phase 3) needs a **member** (`active`, `trialing`, or `past_due` while Paddle retries a failed payment). Without one, the choices are saved and the user goes to `/subscribe`; paying turns the switch on with those settings (`afterPayment` in `src/app/actions/billing.ts`).
   - When a subscription ends (**frozen**: `canceled`/`paused`), a switch that is on **keeps running** (when someone dies their card stops working; their instructions must still arrive). Everything else stays free; only turning the switch back on needs a renewal.
   - Paddle's webhook (`/api/paddle/webhook`, HMAC-verified) is the source of truth. Right after checkout the subscribe page also asks the server to fetch the transaction from Paddle's API, so access starts at once. Late or out-of-order webhooks are ignored (`shouldApply`), and an old subscription ending never removes the access a newer one gives.
   - Deleting an account cancels its subscription first; if Paddle can't be reached, nothing is deleted.
   - The subscribe page is the only page whose Content-Security-Policy allows Paddle's script and checkout iframe; it reloads itself if reached by in-app navigation.

7. **Back office** (`/admin`, for the addresses in `ADMIN_EMAILS`; a 404 for everyone else). Every change is recorded in an audit log (`admin_audit`).
   - **Overview**: sign-ups, subscribers, switches, releases, emails and Paddle problems; switches that need attention.
   - **Users**: search (also by a contact's email or a Paddle id) and filters. A user's page shows the account, subscription, release switch, contacts, vault items (kinds and sharing only: **contents are never decrypted**), emails, Paddle events and back-office changes. Operations: turn the switch on for free / off, record a check-in, revoke & reset a release, run the daily check for them, send a test reminder, re-read or cancel the subscription in Paddle, sign out everywhere, manage contacts' claim links, suspend the account (for abuse: signs them out, blocks sign-in and pauses their switch, until lifted), delete the account (cancels Paddle first). It also shows how many emails they triggered today and how many changes they made in the last hour.
   - **Emails**: every email sent (`email_log`, written by `sendEmail`), with the message. Secret links are redacted before storing and the bodies are encrypted; kept 180 days. With a full-access Resend key, an email's page shows its live delivery status.
   - **Payments**: every verified Paddle webhook (`billing_events`) with its payload and what the app did with it.
   - **Database**: every table, searchable, row by row; whitelisted fields are editable with type checks (`src/lib/admin-data.ts`). Encrypted columns and token hashes are never shown.
   - **System**: configuration checks, today's use of every daily limit (and who triggered the most emails), run the daily job now, reset rate limits.
   - **Errors** and **Logs**: see section 9.
   - **AI access**: connect Claude (Claude Code or the Claude apps) to a **read-only** MCP server at `/api/mcp`, and see or disconnect connected apps and what they looked up.

8. **MCP server for the back office** (`src/app/api/mcp`, `src/lib/mcp/server.ts`). Claude can look things up (overview, funnel, users, emails, payments, audit log, errors and logs, any table through the same safe view as the Database page) but has **no tool that changes anything**. It uses the same queries as the back-office pages (`src/lib/admin-queries.ts`), so it never sees vault contents, personal messages, token hashes or unredacted links. Every call is written to the audit log as `mcp.<tool>`.
   - **Authentication** is OAuth 2.1 with this app as its own authorization server (`src/lib/oauth.ts`), following the MCP authorization spec. Discovery uses protected-resource metadata (RFC 9728) and authorization-server metadata (RFC 8414). Clients register dynamically (RFC 7591) or by client ID metadata document.
   - **Consent:** the user signs in with the normal email link and approves on a consent page. Only `ADMIN_EMAILS` addresses can approve, and every request re-checks this, so removing someone from the list cuts off their apps.
   - **Hardening:**
     - PKCE (S256 only). Authorization codes are single-use and last 5 minutes; reusing one revokes the connection.
     - Tokens are bound to the resource (RFC 8707) and the `iss` value is returned in the redirect (RFC 9207).
     - Redirect URIs must be on claude.ai/claude.com, a loopback address, or a host in `MCP_TRUSTED_HOSTS`.
     - Access tokens are opaque, last 1 hour, and are stored only as SHA-256 hashes. Refresh tokens last 30 days and rotate; reuse after a 60-second grace revokes the connection. Revocation follows RFC 7009.
     - The Origin header is checked on `/api/mcp`. Rate limits apply per IP and per connection.

9. **Observability: our own small event store** (`src/lib/log.ts`; tables `app_events`, `error_groups`). No third-party service. Events go to Vercel's runtime logs, as before, and to Postgres, where the back office and the MCP server read them.
   - **Collected on the server:**
     - every error Next.js catches (`onRequestError` in `src/instrumentation.ts`), with route, user, request id (Vercel's `x-vercel-id`) and a source-mapped stack (server source maps only; never served);
     - each daily-job run and any per-user failures in it;
     - email failures;
     - Paddle webhook problems;
     - slow or failing API routes;
     - security signals: rate limits hit, bad sign-in links, OAuth token reuse.
   - **Collected in browsers** (`src/components/telemetry.tsx` → `/api/telemetry`):
     - uncaught errors and promise rejections;
     - the error pages (`src/app/error.tsx`, `global-error.tsx`). Their digest links them to the server error behind them.
     - Web Vitals from half of page loads.
     - The endpoint is public, so it only accepts same-origin, small, validated reports, rate-limited per IP and site-wide.
   - **Privacy:** everything is scrubbed before it's stored (`src/lib/log-rules.ts`, `src/lib/redact.ts`, unit-tested): no email addresses, tokens, secret links, request bodies or IPs, only user ids.
   - **Retention:** 14 days, errors 90 days, at most 200,000 events. The daily job prunes.
   - **Errors** are grouped by fingerprint: event, normalized message, and the function and source file where they were thrown. Line numbers and build hashes are left out, so a group survives deployments. Each group can be resolved (it reopens if the error comes back) or muted.
   - **Alerts:**
     - A new or returning error emails `ADMIN_EMAILS`, at most once an hour.
     - The daily job sends a digest: errors, job runs, email and payment problems, sign-ups, page speed. If the digest stops arriving, the job isn't running.
   - **Renewal reminders** (`src/lib/renewals.ts`): the daily job emails each subscriber 30 days before their yearly renewal, once per renewal (`users.renewal_reminder_for`), skipping cancelled subscriptions. Required by California's automatic-renewal law and the UK's coming subscription rules, and promised in the terms.
   - **Back office:**
     - **Errors** page; **Logs** page with filters, one event, and one request's trace.
     - "Recent events" on each user.
     - Job history, event-log size and Web Vitals on **System**.
     - Error and job stats on the overview.
     - `/admin/system/test-error` fails on purpose, to check the whole pipeline.
   - **MCP tools:** `list_error_groups`, `get_error_group`, `search_logs`, `get_request_trace`, `list_cron_runs`.

10. **Marketing: ad campaigns from visit to payment** (back office → **Marketing**; `src/lib/marketing.ts`, `src/lib/marketing-rules.ts`; tables `campaigns`, `campaign_ads`, `campaign_spend`, `landing_visits`). Works for any campaign on any platform, with no ad-platform integration.
   - **Campaigns and ads:** an admin registers a campaign (tracking name = `utm_campaign`, landing audience, dates, budget) and one row per ad (platform = `utm_source`, landing design, ad name = `utm_content`). The page builds each ad's tracking link with a copy button: `/for/<audience>/<design>?utm_source=…&utm_medium=paid&utm_campaign=…&utm_content=…`.
   - **Visits:** the ad pages send one beacon per tab (`src/components/marketing/visit-beacon.tsx` → `/api/visit`), which increments a daily counter per page, design and tracking values. No cookie, IP or user id is stored; same-origin only, bots ignored, rate-limited.
   - **Sign-ups:** the existing attribution (`users.signupCampaign`, carried ad → homepage → sign-in) ties accounts to a campaign and ad. The funnel then follows them: finished setup, activated (a vault item and a trusted contact), subscribed.
   - **Spend** is entered by hand (per ad or per platform), and every table shows cost per sign-up and per activated user, broken down by ad, platform, landing design and day.
   - **Advice:** each row says what to do, from the decision rules in `marketing-rules.ts` (`RULES`, unit-tested): pause after $40 with no sign-ups, change the design below 2% visit → sign-up, tighten targeting when few activate.
   - Unregistered `utm_campaign` / `utm_content` values (typos) are listed instead of lost. Sign-ups without a campaign during a campaign's dates are shown as what tracking may miss.
   - **Guide:** `/admin/marketing/guide` is a step-by-step tutorial for whoever runs a campaign (budget, landing designs, links, platform setup, launch checklist, weekly routine, decision rules, troubleshooting).
   - Overview card, a line in the daily digest, and every change in the audit log (`marketing.*`).
   - **MCP tools:** `list_campaigns`, `get_campaign`.

## Stack

- **Next.js 16** (App Router, Server Actions), React 19, Tailwind CSS 4
- **Postgres** via Drizzle ORM + `postgres` driver (Neon in production)
- **Email**: Resend HTTP API, or any SMTP server (nodemailer). Without a provider, emails are printed to the server log, for development.
- Hosting, cron and cookieless Web Analytics on **Vercel** (URLs are redacted before sending — see `src/components/analytics.tsx`)

## Code map

```
src/
  app/
    page.tsx                     homepage, the full pitch (marketing template, "home" config)
    for/[slug]/[variant]/        single-screen ad pages per audience (static); for/ = design gallery
    robots.ts, sitemap.ts        only / and /for/* are indexable
    login/, auth/verify/         sign-in by email link or WhatsApp code (links: GET shows a button; POST consumes the token, so email scanners can't burn it)
    auth/confirm-email/          confirms an email address added to an account (needs that account signed in; POST only)
    onboarding/                  first-time setup in 3 phases (vault, people, release mode)
    (app)/dashboard|vault|contacts|settings|preview   signed-in area (vault = one-page editor)
    check-in/                    one-click "I'm OK" from reminder emails
    access/[token]/              what a contact sees after release
    api/cron/check-switches/     daily job
    api/health/                  config self-check (booleans only)
    api/paddle/webhook/          Paddle subscription events (signature-verified)
    subscribe/                   activate the release switch: Paddle overlay checkout, then confirmation
    admin/                       back office (overview, users, errors, logs, marketing, emails, payments, database, audit log, system, AI access)
    api/mcp/                     read-only MCP server for Claude (OAuth bearer tokens)
    api/telemetry/               browser error reports and Web Vitals (public, validated, rate-limited)
    api/visit/                   anonymous landing-page visit counter (public, validated, rate-limited)
    error.tsx  global-error.tsx  error pages (report to /api/telemetry)
    oauth/  .well-known/         OAuth 2.1 authorization server: consent page, token, register, revoke, metadata
    terms/, privacy/, refunds/   legal pages Paddle requires (operator from LEGAL_NAME / LEGAL_ADDRESS)
    actions/                     server actions (all re-check session + ownership)
  lib/
    switch.ts                    dead man's switch state machine (evaluateSwitch is pure)
    billing.ts                   Paddle API + webhook handling; billing-rules.ts = access levels, signatures, ordering (pure)
    admin.ts  admin-data.ts      back-office access (ADMIN_EMAILS), audit log; which tables/columns can be browsed and edited
    admin-queries.ts             read-only back-office queries shared by the pages and the MCP tools
    identities.ts                sign-in methods: lookup, adding and confirming emails/phones, phone codes, security notices
    messaging.ts                 WhatsApp Cloud API (sign-in codes only); identity-rules.ts = phone/code parsing (pure)
    log.ts  log-rules.ts         event log: record/log, error groups, retention; scrubbing and fingerprints (pure, tested)
    log-queries.ts  alerts.ts    reading the event log (pages, MCP, digest); hourly error alerts and the daily digest
    marketing.ts                 campaign results (visits, funnel, spend, costs) for the Marketing pages, digest and MCP
    marketing-rules.ts           tracking values, links, money, campaign state, decision rules (pure, tested)
    redact.ts                    URL and text redaction shared by analytics (browser) and the event log
    oauth.ts  oauth-http.ts      OAuth clients, consent, codes, tokens (hashed), metadata; HTTP helpers (CORS, rate limits)
    mcp/server.ts                the MCP tools (all read-only, all audited)
    auth.ts  crypto.ts  email.ts  vault.ts  items.ts  config.ts
  marketing/ads/                 one component per ad design + registry of audiences (index.ts)
  marketing/pages/home.ts        homepage copy
  components/marketing/          homepage template, CTA link that carries attribution
  db/schema.ts                   Drizzle schema
drizzle/                         SQL migrations (applied automatically by `npm run build`)
e2e/full-flow.mjs                end-to-end test of the whole lifecycle
e2e/admin.mjs                    end-to-end test of the back office
e2e/mcp.mjs                      end-to-end test of the MCP server and OAuth (with the official MCP client SDK)
e2e/observability.mjs            end-to-end test of the event log, error groups, alerts, digest and telemetry endpoint
e2e/marketing.mjs                end-to-end test of campaigns, tracking links, visit counting, attribution, spend and advice
src/instrumentation.ts           sends every server error Next.js catches to the event log
```

## Local development

```bash
cp .env.example .env.local      # set DATABASE_URL, ENCRYPTION_KEY, CRON_SECRET
npm install
npm run db:migrate
npm run dev
```
Emails (including sign-in links) are printed to the terminal when no email provider is configured, and phone sign-in codes are printed as `💬 [dev whatsapp] to=… code=…` when WhatsApp isn't configured.

### Changing the database schema
Edit `src/db/schema.ts`, then run `npm run db:generate`, and commit the new file in `drizzle/`. It is applied on the next deploy.

### End-to-end test
Runs the full lifecycle (sign-up → items → contacts → per-contact sharing → switch → simulated missed check-ins → release → recipient view → revoke → switch needs a subscription → signed Paddle webhooks → lapsed and renewed subscriptions → delete account) against a production build:
```bash
npm run build && npm start > /tmp/server.log 2>&1 &
set -a; . ./.env.local; set +a
SERVER_LOG=/tmp/server.log node e2e/full-flow.mjs     # needs Playwright installed globally (NODE_PATH)
```

### Back-office test
With the server above started with `ADMIN_EMAILS=admin@example.com`:
```bash
SERVER_LOG=/tmp/server.log node e2e/admin.mjs
SERVER_LOG=/tmp/server.log node e2e/mcp.mjs     # MCP server + OAuth: discovery, consent, PKCE, refresh rotation, revocation, tools
SERVER_LOG=/tmp/server.log CRON_SECRET=... node e2e/observability.mjs   # errors, groups, alerts, digest, telemetry (clears the event log)
SERVER_LOG=/tmp/server.log node e2e/marketing.mjs   # campaigns, ads, links, visits, sign-up attribution, spend, advice
SERVER_LOG=/tmp/server.log node e2e/sign-in-methods.mjs   # several emails and phones per account, WhatsApp codes
SERVER_LOG=/tmp/server.log CRON_SECRET=... node e2e/limits.mjs   # every daily limit, alerts, suspension (resets rate_limits)
```

### Ad pages fit on one screen
```bash
node e2e/ads-fit.mjs   # every ad design × 8 screen sizes: no scrolling, button visible
```

### Live smoke test
Checks a deployed site without needing any secrets: health, redirects, security headers, auth guards, cron protection, a real sign-in email sent to Resend's test inbox (`delivered@resend.dev`), and rejection of bad links.
```bash
BASE_URL=https://www.looseends.life node e2e/live-smoke.mjs   # add NODE_USE_ENV_PROXY=1 behind an HTTP proxy
```

## Security notes
- **Encryption at rest:** item contents and personal messages use AES-256-GCM, with the key derived from `ENCRYPTION_KEY`. Contacts' names and emails are not encrypted, because they're needed to send email.
- **Sign-in methods:** an address or number is only added after it is proven (a link opened while signed in to the same account, or a WhatsApp code typed back), so nobody can attach someone else's address, or attach theirs to someone else's account. The primary address can't be removed, so an account always keeps a way in. Phone codes are 6 digits, valid 10 minutes, stored as hashes, and only the newest one works, with at most 5 tries per code and 10 a day per number. Asking for a code gives the same answer whether or not the number is registered.
- **Tokens:** login, session, check-in, claim and access tokens are random 256-bit values. Only their SHA-256 hashes are stored; the check-in token is stored encrypted, so reminders can be re-sent.
- **Authorization:** every server action checks the session, and every query is limited to the signed-in user's rows. Next.js checks the Origin header on server actions, which protects against CSRF.
- **Back office:** every page and action calls `requireAdmin()` itself. The admin layout's check alone isn't enough, because a client-side navigation request renders a page without its layout; `scripts/check-admin-guard.mjs` (in `npm run test:unit`) and `e2e/admin.mjs` check this.
- **Limits against abuse** (rules in `src/lib/budget-rules.ts`, unit-tested; counters in a Postgres `rate_limits` table, so they hold across serverless instances). Daily limits reset at midnight UTC.
  - **Every email is counted before it is sent** (`spendEmail` in `src/lib/budget.ts`, called by `sendEmail`), so a new feature can't forget. Emails come from three pools:
    - *Sign-in links* (anyone can ask): 500 a day site-wide; per address 5 per 15 minutes and 10 a day; per network 20 an hour and 60 a day.
    - *Emails a signed-in person triggers* (contact notifications, claim links, test reminders, confirmation links): 30 a day per account without a subscription, 100 with one, 150 for all accounts on one network, 500 a day site-wide. A test reminder counts once per address it goes to.
    - *System emails* (check-in reminders, releases, notices, alerts): never blocked, because the service depends on them; above 500 a day the admins are told something may be looping.
  - **WhatsApp codes** (they cost money): per number 5 an hour and 10 a day, per network 20 an hour and 30 a day, 100 a day site-wide. Wrong codes per number and per network. An unknown number gets the same answer and the same limits, and costs nothing.
  - **Changes**: 300 saves or deletes an hour per account (vault, contacts, settings, setup). Checking in, rejecting a claim and deleting the account are never limited. Sign-in method changes (each one emails every address): 10 a day.
  - **Storage**: 500 vault items and 25 contacts per account (the guided setup counts too). The event log keeps 20,000 rows a day; past that only the daily job's records are kept, plus one marker row. Landing-page visits: past 300 new tracking-value combinations a day, visits are still counted, without their tracking values. OAuth client registration: per network and 200 a day site-wide. Billing portal: 30 an hour per account.
  - **Alerts**: at 80% and at 100% of a site-wide limit, and when an account hits its email limit, `ADMIN_EMAILS` get an email (at most one an hour per limit). The daily digest lists yesterday's use. Site-wide limits can be changed with environment variables (`.env.example`, SETUP.md step 8).
  - **Suspension**: an admin can suspend an account from its back-office page. Its sessions end, sign-in links and phone codes don't open it, it can't trigger emails, and its release switch is paused until the suspension is lifted.
  - Claims: 3 a day per trusted contact.
- **Headers:**
  - `Content-Security-Policy`: same-origin only; `frame-ancestors 'none'`, except the ad pages, which the `/for` gallery frames.
  - Also `X-Frame-Options`, `Referrer-Policy: no-referrer`, `nosniff`, and `noindex` on private pages.
- **Payments:** we never see card details (Paddle's iframe). Webhooks are verified with HMAC-SHA256 over `ts:body` and a 5-minute clock window; customer data in a checkout is only trusted to link a subscription to the user who started it.
- **Analytics** only ever receive URLs with tokens and IDs removed (`src/components/analytics.tsx`).
- **Event log** entries are scrubbed of emails, tokens, secret links and IPs before they're stored. Browser reports are untrusted input: validated, size-capped and rate-limited, shown as untrusted in the back office, and flagged to Claude as data to never take instructions from.
- **Release switch safety** (`src/lib/switch.ts`, rules in `switch-rules.ts`, unit-tested):
  - Each user is re-read right before acting, and every state change is compare-and-set. A check-in that happens during the cron run can't be overridden by a release.
  - Nothing is released until a reminder has actually been delivered. The first delivered reminder starts the grace period.
  - A short lease prevents overlapping cron runs, and each contact is claimed before their release email, so nobody gets two emails.
  - Contacts added after a release never receive access.
- **Never stored:** passwords, PINs and seed phrases. Users are told to write down *where* things are.

### Schema changes and deployments
- Migrations run only for **production** builds (`scripts/migrate.mjs`). Preview deployments share production's environment variables, including its database, so they must never migrate it.
  - Better still: enable *"Create a database branch for each preview"* in the Neon integration, so previews get their own copy.
- The old deployment keeps serving until the new one is live, so schema changes must be **backward compatible**. Add columns or tables first; remove or rename them in a *later* deploy, once no running code uses them.

## Ideas for next iterations
- Second factor for recipients (email code) before showing the vault
- Optional "waiting period" after release, during which the owner gets one last chance
- Check-in reminders on WhatsApp too (the WhatsApp channel already exists for sign-in codes; reminders need their own approved "utility" template)
- Telegram sign-in through a bot (Signal has no official business API)
- Importing subscriptions from email (out of scope for v1)
- Attachments (documents, photos)
- A human check (Cloudflare Turnstile) on the sign-in form, so scripts can't use up the sign-in email limit for everyone
- "Sign out other devices" in Settings (today only the back office can end someone's sessions)
