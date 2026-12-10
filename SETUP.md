# Setup guide: deploy Loose Ends (one-time, about 30–45 minutes)

You only do this once. After that, every change pushed to the `main` branch on GitHub deploys automatically, and the database schema updates itself during the deploy.

## The services and why each one was chosen

| Need | Service | Cost to start | Why this one |
|---|---|---|---|
| Code hosting | **GitHub** (you already have it) | Free | Vercel deploys straight from it |
| Hosting + daily job | **Vercel** (Hobby plan) | Free | Made for Next.js. Its built-in *Cron Jobs* run our daily "has this person checked in?" check, so we don't need a separate scheduler |
| Database | **Neon Postgres**, added *through* Vercel | Free tier | One click inside Vercel. It creates the database and sets `DATABASE_URL` for you |
| Email | **Resend** | Free tier (about 3,000 emails/month) | Simplest API, good deliverability, and its dashboard shows every email sent |
| Email domain | Any domain you own (we use `looseends.life`) | About $10/year | **Required by Resend to email anyone other than yourself.** Contacts must receive emails from a real domain or the emails land in spam |
| Payments | **Paddle** (merchant of record) | No monthly fee; 5% + $0.50 per payment | Paddle sells to your customers on your behalf: it charges cards, and calculates, collects and files **EU VAT and US sales tax** for you, sends invoices and handles refunds and chargebacks. Stripe is cheaper per payment but leaves tax registration and filing in every EU country and US state to you |

> ⚠️ Vercel's free Hobby plan is for **personal, non-commercial** use. Upgrade to Pro ($20/month) before you start charging (Step 7). No code changes are needed.

---

## Step 1: GitHub repository
1. Go to https://github.com/new
2. **Repository name:** `looseends`. **Visibility:** Private. **Do not** add a README, .gitignore or license, so the repo stays empty.
3. Click **Create repository**.
4. Tell Claude that it's created. Claude pushes the code.

## Step 2: Generate two secrets
You need two long random strings. Generate each one **separately**:

- **Mac or Linux terminal:** run `openssl rand -base64 32`
- **Any browser:** open the developer console (F12 → Console) and run `crypto.randomUUID() + crypto.randomUUID()`

Call them **SECRET A** (encryption key) and **SECRET B** (cron secret).

> 🔐 Store **SECRET A** in your password manager. It encrypts every vault. If you lose or change it, all stored data becomes unreadable. Never paste it into a chat.

## Step 3: Email with Resend
1. Sign up at https://resend.com.
2. **Domains → Add Domain** and enter your domain. You can use a subdomain such as `mail.yourdomain.com`.
3. Resend shows some DNS records (TXT/MX). Add them where your domain's DNS is managed (Vercel, Cloudflare, Namecheap…). Wait until Resend shows the domain as **Verified**. This usually takes minutes, occasionally a few hours.
4. **API Keys → Create API Key**. Choose permission **Sending access**. Copy the key (it starts with `re_`).

> No domain yet? You can still finish everything and test, but Resend will only deliver to **your own** Resend account email. Login links to you will work; emails to contacts won't, until you verify a domain. (Alternative without a domain: Gmail SMTP with an App Password. See "Option B" at the end.)

## Step 4: Vercel project and database
1. Sign up at https://vercel.com with **Continue with GitHub**.
2. **Add New… → Project** → import the `looseends` repository. If it's not listed, click *Adjust GitHub App Permissions* and grant access to it.
3. Leave all build settings at their defaults. Open **Environment Variables** on the same screen and add:

   | Name | Value |
   |---|---|
   | `ENCRYPTION_KEY` | SECRET A |
   | `CRON_SECRET` | SECRET B |
   | `RESEND_API_KEY` | the `re_…` key from Resend |
   | `EMAIL_FROM` | `hello@looseends.life` (must use the domain you verified in Resend) |
   | `APP_NAME` | *(optional)* defaults to `Loose Ends`; shown in the site and as the email sender name |

4. Click **Deploy**. **The first deploy fails with "DATABASE_URL is not set". That's expected**, because there's no database yet.
5. In the project, open the **Storage** tab → **Create Database** → **Neon** (Serverless Postgres) → pick the region closest to your users → accept the defaults → **Connect** it to the project, for all environments. This adds `DATABASE_URL` automatically.
6. Go to **Deployments** → on the failed deployment click **⋯ → Redeploy**. The build now creates the database tables and succeeds.

## Step 5: (Optional) Custom domain
Project → **Settings → Domains** → add `yourdomain.com` (or `app.yourdomain.com`), and follow the DNS instructions. Then add the environment variable `APP_URL` = `https://yourdomain.com` and redeploy, so links in emails use your domain. Without this, links use the `*.vercel.app` address, which works fine.

## Step 6: Check it works
1. Open `https://<your-project>.vercel.app/api/health`. You should see `"ok": true`. If a value is `false`, that is the setting to fix.
2. Open the site, sign up with your email, and click the link you receive.
3. Go to **Check-in & settings** → **Send me a test reminder email**.
4. In Vercel → **Settings → Cron Jobs**, you should see `/api/cron/check-switches` scheduled daily.

## Step 7: Payments with Paddle
Accounts, vaults and contacts are free; a subscription turns the release switch on. Until the four `PADDLE_*` variables below are set, the subscribe page says "Subscriptions open very soon", so nobody can turn a switch on.

### 7a. Test with Paddle's sandbox (about 20 minutes, no approval needed)
The sandbox is a separate Paddle account where nothing is real: test cards, no money.

1. Sign up at https://sandbox-login.paddle.com/signup.
2. **Tax settings:** Paddle → *Business account* → *Tax* (or *Checkout settings*): set the default tax mode to **based on location**. EU customers then see prices with VAT included (€39 means €39), and US customers see sales tax added at checkout, as each expects.
3. **Product and price:** *Catalog → Products → New product*
   - Name: `Loose Ends` · Tax category: **Standard digital goods** (or **SaaS** if offered)
   - *New price*: Billing **yearly** (every 1 year) · Base price **EUR 39.00** · Tax mode **Account setting** · no trial (optional: add one; trials work too)
   - *Price overrides → add country*: **United States → USD 39.00**
   - Save and copy the price ID (`pri_…`).
4. **Default payment link:** *Checkout → Checkout settings → Default payment link* = `https://www.looseends.life/subscribe`.
5. **API key:** *Developer tools → Authentication → API keys → New API key*.
   - Permissions: read & write for **Subscriptions**, **Customers** and **Customer portal sessions**; read for **Transactions**.
   - Expiry: choose the **longest** option and put the expiry date in your calendar. When the key expires, the "Manage subscription" button and cancelling on account deletion stop working until you replace it (payments and webhooks keep working).
   - Copy the key (`pdl_sdbx_apikey_…`).
6. **Client-side token:** same page → *Client-side tokens → New* → copy it (`test_…`).
7. **Webhook:** *Developer tools → Notifications → New destination*
   - URL: `https://www.looseends.life/api/paddle/webhook` (the `www.` address: the bare domain redirects, and webhooks don't follow redirects)
   - Events: all **subscription.\*** events (created, updated, activated, canceled, past_due, paused, resumed, trialing) and **transaction.completed**
   - Save, then copy the **secret key** (`pdl_ntfset_…`).
8. **Vercel → Settings → Environment Variables** (Production), then **Redeploy**:

   | Name | Value |
   |---|---|
   | `PADDLE_CLIENT_TOKEN` | the `test_…` client-side token |
   | `PADDLE_API_KEY` | the API key |
   | `PADDLE_PRICE_ID` | the `pri_…` price ID |
   | `PADDLE_WEBHOOK_SECRET` | the notification secret key |
   | `LEGAL_NAME` | your name or company name, shown on the terms and privacy pages |
   | `LEGAL_ADDRESS` | your business address (required in the EU and UK for the terms and privacy notice) |
   | `UK_REPRESENTATIVE` | *(once appointed)* your UK GDPR representative's name, address and email, shown in the privacy notice |
   | `SUPPORT_EMAIL` | an address you read (defaults to `support@looseends.life`, which only works if you set up forwarding for it) |

9. **Test:** `/api/health` shows `"payments": "sandbox"`. Sign up with a new email and pay with card **4242 4242 4242 4242**, any future expiry date, any CVC. Finish onboarding with a contact first; after paying, your switch turns on within a few seconds. In *Settings → Manage subscription* you can see the invoice and cancel; Settings then says when it ends.

### 7b. Go live (Paddle reviews your account; usually a few days)
1. Upgrade Vercel to **Pro** (commercial use) and Resend to **Pro** when you expect more than 100 emails a day.
2. Sign up for a live account at https://login.paddle.com/signup and complete **verification**: business details, identity, and the bank account for payouts.
3. **Website approval:** *Checkout → Website approval* → add `looseends.life`. Paddle checks the site; everything it looks for is already live: the product description (homepage), **pricing** (`/#pricing`), **terms** naming Paddle as merchant of record (`/terms`), a **refund policy** (`/refunds`), a **privacy notice** (`/privacy`) and a contact email. Have a lawyer review those three pages: they are good drafts, not legal advice.
4. Repeat 7a steps 2–7 in the **live** dashboard (all IDs and keys are different).
5. In Vercel, replace the four `PADDLE_*` values with the live ones (the client token starts with `live_`) and redeploy. `/api/health` now shows `"payments": "production"`.
6. Buy a subscription with your own card, then refund yourself in Paddle (*Transactions → the payment → Refund*).

## Step 8: Back office
1. In Vercel → **Settings → Environment Variables**, add `ADMIN_EMAILS` = your email address (several, separated by commas, for more people). Redeploy.
2. Sign in to the site normally with that address. A dark **Back office** button appears in the header; it opens `https://www.looseends.life/admin`. For everyone else that address is a "page not found".
3. *(Optional)* To see live delivery status (delivered, bounced…) on an email's page, the `RESEND_API_KEY` must have **Full access** (Resend → API Keys). A "Sending access" key still sends email; the back office then just says the status is unavailable.

### Errors, logs and alerts (nothing to set up)
The app keeps its own event log; there is no service to sign up for.
- **Alerts:** the addresses in `ADMIN_EMAILS` get an email when a new error appears (at most one an hour), plus a **daily digest** after the daily job. If the digest stops arriving, the daily job isn't running: check Vercel → **Settings → Cron Jobs**.
- **Where to look:** Back office → **Errors** (each distinct error, with Resolve and Mute buttons) and **Logs** (everything, with filters).
- **Check it once on the live site:** Back office → **System** → "open a page that fails on purpose". You should see an error page, then the error under **Errors**, then an alert email.

### Daily limits (nothing to set up, but check the email numbers)
The app limits what anyone can make it send or store, so a script or an abusive user can't run up your bills (README → Security notes lists every limit). Admins get an email at 80% and at 100% of a site-wide limit; Back office → **System** → **Daily limits** shows today's use.
1. **Fit the email limits to your Resend plan.** By default up to 500 sign-in emails and 500 emails people trigger can go out a day, plus reminders and releases (never blocked). If your Resend plan allows fewer a day (check Resend → **Settings → Billing**), lower `SIGNIN_EMAILS_PER_DAY` and `USER_EMAILS_PER_DAY` in Vercel → **Settings → Environment Variables** so the total fits, and redeploy. The same goes for `PHONE_CODES_PER_DAY` (WhatsApp codes, 100 a day) if you turn on step 9.
2. **A limit reached on a legitimately busy day:** the alert email names the variable to raise; raise it and redeploy. To let one blocked person try again at once: Back office → **System** → **Reset all counters**.
3. **Someone abusing the service:** Back office → **Users** → their page → **Suspend account**. They're signed out at once and can't sign in, trigger emails or have anything released until you lift it.

### Spending caps at the providers (recommended)
The limits above stop abuse through the app. A cap at each provider also protects you from anything else (a bug, a leaked key). Plans and menus change, so check what yours offers:
- **Vercel:** on a paid plan, **Settings → Billing → Spend Management** lets you set a monthly amount and what happens when it's reached.
- **Neon:** the free plan stops at its limits instead of charging. On a paid plan, keep the compute size's upper limit low in the project's compute settings.
- **Resend:** check whether going over your plan's allowance charges extra or stops sending, and set an alert if it offers one.
- **Meta (WhatsApp, step 9):** you pay per message. Watch spending in Meta Business Suite → **Billing**; the app sends at most `PHONE_CODES_PER_DAY` codes a day.

### Ad campaigns (nothing to set up)
Back office → **Marketing** → **How to run a campaign** walks through a campaign step by step. In short: register the campaign, add one row per ad, paste each ad's tracking link into the ad platform, and enter what each ad spent once a week. Finish **7b** (payments live) before spending most of an ad budget: until then nobody can subscribe.

## Step 9: (Optional) Sign-in by phone with WhatsApp
Everyone can already add several email addresses to their account (Settings → Sign-in methods). Signing in with a phone number needs WhatsApp's business API, run by Meta. Until the variables below are set, the phone option simply doesn't appear. Meta charges for each code it delivers; the price depends on the recipient's country (Meta's "WhatsApp Business Platform pricing" page, *authentication* category).

1. **App:** at https://developers.facebook.com → **My Apps → Create app** → type **Business**, linked to your Meta business portfolio. Add the **WhatsApp** product.
2. **Number:** WhatsApp → **API Setup**. A free test number works at once, but only towards up to 5 numbers you list there: fine for trying it. For real use, **Add phone number**: a number that is *not* already used by a WhatsApp app (a new SIM or a landline works; it's verified by SMS or a call). Copy its **Phone number ID**.
3. **Business verification** (Business settings → Security centre) lifts the low starting limit on messages a day; Meta takes a few days.
4. **Template:** WhatsApp Manager → **Message templates → Create template**:
   - Category **Authentication**, name `login_code`, language **English**.
   - Code delivery: **Copy code**. Tick "Add security recommendation" and set the expiry to **10 minutes** (codes expire after 10 minutes).
   - Submit. Authentication templates are usually approved within minutes.
5. **Permanent token:** Business settings → **Users → System users → Add** (role Admin). **Assign assets**: the app and the WhatsApp account, full control. **Generate new token** for the app with the permissions `whatsapp_business_messaging` and `whatsapp_business_management`, and set it to never expire. Copy it: it's shown once.
6. **Vercel** → Settings → Environment Variables (Production), then redeploy:

   | Name | Value |
   |---|---|
   | `WHATSAPP_TOKEN` | the system user token (secret) |
   | `WHATSAPP_PHONE_NUMBER_ID` | the Phone number ID from step 2 |
   | `WHATSAPP_CODE_TEMPLATE` | *(optional)* the template name, if not `login_code` |
   | `WHATSAPP_TEMPLATE_LANGUAGE` | *(optional)* the template's language code exactly as WhatsApp Manager shows it, if not `en` (e.g. `en_US`, `pt_PT`) |
   | `WHATSAPP_API_VERSION` | *(optional)* Graph API version, default `v23.0`; raise it when Meta retires that version |
7. **Check:** `/api/health` shows `"phoneSignIn": "whatsapp"`. Sign in, go to **Settings → Sign-in methods → Add a phone number**, type your number with its country code and the code you receive. Sign out, then sign in with **Phone (WhatsApp)**. If no message arrives, Back office → **Errors** shows Meta's reason (`identity.code_send_failed`).

> Privacy: Meta receives the phone number and the code. The privacy notice already lists it as a processor "only if you add a phone number".

## Step 10: (Optional) Let Claude read the back office
Claude can look things up in the back office for you, such as "who signed up this week and from which ad?", "why didn't this user get their reminder?" or "what broke after yesterday's deploy?". It is **read-only**: it can't change, send or delete anything, and it never sees vault contents. Nothing to configure in Vercel; you only need Step 8.

- **Claude Code:** run this once in a terminal:
  ```bash
  claude mcp add --transport http looseends https://www.looseends.life/api/mcp
  ```
  Then in Claude Code type `/mcp`, pick **looseends**, and choose **Authenticate**.
- **Claude app (web, desktop, phone):** **Settings → Connectors → Add custom connector**. Name it "Loose Ends", use the URL `https://www.looseends.life/api/mcp`, and click **Connect**.

Either way, a browser opens on looseends.life. Sign in with your back-office address and click **Allow**. Use the `www.` address exactly as written above.

Back office → **AI access** lists connected apps (with a **Disconnect** button) and everything they looked up. Every call is also in the audit log.

> Privacy: the AI reads users' account data (emails, names, subscription and switch status), but not the encrypted vault. In Claude's settings, consider turning off **Help improve Claude** (Settings → Privacy) for the account you connect.

That's it. 🎉

---

### Option B: Gmail instead of Resend (no domain needed)
1. Turn on 2-Step Verification on the Google account, then create an App Password at https://myaccount.google.com/apppasswords.
2. In Vercel, **don't** set `RESEND_API_KEY`. Set these instead:
   `SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=465`, `SMTP_USER=you@gmail.com`, `SMTP_PASS=<app password>`, `EMAIL_FROM=you@gmail.com`.

Gmail limits you to about 500 emails/day and is more likely to land in spam, so treat it as a stopgap.

### Optional: let Claude manage Vercel directly
Right now Claude's cloud sandbox can only reach GitHub. Pushing to GitHub is enough to deploy. If you also want Claude to read deploy logs or change environment variables itself:
1. Create a token at https://vercel.com/account/settings/tokens.
2. In the Claude Code environment settings, add it as `VERCEL_TOKEN`, and add `api.vercel.com` and `*.vercel.app` to the allowed network domains.
3. Start a new session.
