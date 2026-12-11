# UI test suite (on demand)

Playwright tests that drive the real app in a browser: a production build (`next build` + `next start`) against a
throwaway Postgres database, with Resend, Paddle and WhatsApp replaced by local fakes. Nothing leaves the machine.

It is a **quality gate you run on demand** (before a release, or against a staging build), not part of the pipeline.
The fast checks for the pipeline are `npm run typecheck`, `npx eslint src` and `npm run test:unit`.

```bash
npm run test:e2e                                   # build, then everything (desktop + phone + site-wide), ~3–4 min
E2E_SKIP_BUILD=1 npm run test:e2e                  # reuse the last build (only if the app code hasn't changed)
npm run test:e2e -- specs/billing.spec.ts          # one file (any Playwright arguments work)
npm run test:e2e -- --project=desktop -g "claim"   # by name
E2E_BROWSERS=all npm run test:e2e                  # also Firefox and WebKit
npx playwright show-report e2e/.results/report     # the HTML report; traces of failed tests are in it
```

## What you need

- **Postgres** on localhost. The database in `E2E_DATABASE_URL` (default
  `postgres://postgres:postgres@localhost:5432/looseends_e2e`) is **dropped and recreated on every run**, so the
  runner refuses a name without `e2e` or `test` in it, and a non-local host unless `E2E_ALLOW_REMOTE_DB=1`.
- **Chromium for Playwright**: `npx playwright install chromium` (once per machine; add `firefox webkit` for
  `E2E_BROWSERS=all`).
- Nothing else: no `.env.local`, no keys. The runner makes up its own secrets for each run.

## How it works

`e2e/run.mjs` resets the database and applies the migrations. It then starts the fakes (`fakes/server.mjs`, port
3101), builds the app and starts it on port 3100, and runs Playwright with `playwright.config.ts`. Everything it
started is stopped at the end. The server's log is in `e2e/.results/server.log`.

- **Fake services.** The app reads `RESEND_API_URL`, `PADDLE_API_URL` and `WHATSAPP_API_URL` (see `serviceUrl` in
  `src/lib/config.ts`). These variables are **ignored on Vercel**, so a stray value can never redirect production
  traffic. The fakes keep every email and WhatsApp message for the tests to read. They answer like the real APIs and
  send signed Paddle webhooks back to the app. Tests can also make any call fail, slow down or time out
  (`fakes.fail(...)`).
- **Paddle checkout.** The browser loads a fake Paddle.js (`fakes/paddle.js`) instead of Paddle's. Its overlay
  "pays" through the fake Paddle API, which sends the same webhooks the real checkout would. Card `4000000000000002`
  is declined.
- **Nothing reaches the internet.** Any browser request to a host other than localhost is blocked. It fails the test,
  and so do an uncaught page error and a Content-Security-Policy violation.
- **Isolation.** Every test makes its own accounts (`uniqueEmail()`) and sends its own network address
  (`x-real-ip`), so per-address and per-network limits don't collide and tests run in parallel.
- **Projects.**
  - `desktop` runs everything.
  - `mobile` (Pixel 7) runs the tests tagged `@mobile`.
  - `global` runs the tests tagged `@global` last, one at a time. These are the ones that touch site-wide state:
    daily budgets, error alerts, and a scan of the whole event log for secrets.
  - The runner raises the site-wide budgets to 100,000, so no other test reaches them by accident.
- **Time.** Nothing waits for real days. Tests move dates in the database (for example `last_check_in_at`) and run
  the daily job through `/api/cron/check-switches`.

## Layout

```
run.mjs                 the runner (database, fakes, build, server, Playwright)
playwright.config.ts
fakes/server.mjs        Resend, Paddle API, WhatsApp, plus a control API for tests
fakes/paddle.js         stand-in for Paddle.js in the browser
support/fixtures.ts     account(), signIn(), admin(), subscribe(), cron(), fakes, sql, newPage()
support/fakes-client.ts reading the fake inbox, injecting failures, driving Paddle subscriptions
specs/                  the tests, one file per area
live-smoke.mjs          not part of this suite: a read-only check of a deployed site (see the main README)
```

## Writing a test

```ts
import { test, expect } from "../support/fixtures";

test("something people do @mobile", async ({ page, account, fakes }) => {
  const acc = await account();                      // signed in, past the guided setup
  await page.goto("/contacts/new");
  // ... use the page like a person would: labels, roles, visible text
  const mail = await fakes.waitForEmail("anna@example.com", { subject: /trusted contact/ });
});
```

- Prefer what a person sees (`getByRole`, `getByLabel`, `getByText`) over CSS selectors.
- Use the database (`sql`) to set up time or state that would take days, and to check what was stored, such as
  encryption.
- Tag a test `@mobile` when its flow should also work on a phone, and `@global` when it changes something every
  test shares.
