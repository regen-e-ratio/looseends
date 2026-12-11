// On-demand end-to-end suite: the real app (production build) and a real, throwaway Postgres database, with fake
// Resend, Paddle and WhatsApp. Usage:
//
//   npm run test:e2e                       everything
//   npm run test:e2e -- specs/vault.spec.ts --headed     any Playwright option or file filter
//   E2E_SKIP_BUILD=1 npm run test:e2e      reuse the last build (only when the app code hasn't changed)
//
// Needs a local Postgres; the database named in E2E_DATABASE_URL (default looseends_e2e on localhost) is dropped
// and created again on every run. See e2e/README.md.
import { spawn } from "node:child_process";
import { mkdirSync, createWriteStream, existsSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import path from "node:path";
import postgres from "postgres";
import { startFakes } from "./fakes/server.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const results = path.join(root, "e2e", ".results");
mkdirSync(results, { recursive: true });

const APP_PORT = Number(process.env.E2E_APP_PORT || 3100);
const FAKES_PORT = Number(process.env.E2E_FAKES_PORT || 3101);
const APP_URL = `http://localhost:${APP_PORT}`;
const DB_URL = process.env.E2E_DATABASE_URL || "postgres://postgres:postgres@localhost:5432/looseends_e2e";

// ---------- 1. a fresh database ----------
const db = new URL(DB_URL);
const dbName = db.pathname.slice(1);
if (!/(e2e|test)/.test(dbName)) {
  console.error(`✖ E2E_DATABASE_URL must name a database containing "e2e" or "test" (it is dropped on every run): ${dbName}`);
  process.exit(1);
}
if (!["localhost", "127.0.0.1", "::1"].includes(db.hostname) && process.env.E2E_ALLOW_REMOTE_DB !== "1") {
  console.error(`✖ E2E_DATABASE_URL points at ${db.hostname}. The suite drops that database; set E2E_ALLOW_REMOTE_DB=1 if that's really meant.`);
  process.exit(1);
}
const adminUrl = new URL(DB_URL);
adminUrl.pathname = "/postgres";
const admin = postgres(adminUrl.toString(), { max: 1, onnotice: () => {} });
try {
  await admin.unsafe(`drop database if exists "${dbName}" with (force)`);
  await admin.unsafe(`create database "${dbName}"`);
} catch (err) {
  console.error(`✖ Couldn't reset the test database at ${db.host}: ${err.message}\n  Is Postgres running? (see e2e/README.md)`);
  process.exit(1);
} finally {
  await admin.end();
}

// Secrets are new on every run, so nothing from a real environment can leak in or be reused.
const secret = () => randomBytes(24).toString("hex");
const env = {
  ...process.env,
  NODE_ENV: "production",
  DATABASE_URL: DB_URL,
  DATABASE_URL_UNPOOLED: "",
  ENCRYPTION_KEY: secret(),
  CRON_SECRET: secret(),
  APP_URL,
  APP_NAME: "Loose Ends",
  EMAIL_FROM: "Loose Ends <hello@looseends.test>",
  RESEND_API_KEY: `re_fake_${secret()}`,
  RESEND_API_URL: `http://127.0.0.1:${FAKES_PORT}/resend`,
  SMTP_HOST: "",
  PADDLE_CLIENT_TOKEN: `test_fake${randomBytes(8).toString("hex")}`,
  PADDLE_API_KEY: `pdl_fake_${secret()}`,
  PADDLE_PRICE_ID: "pri_e2e",
  PADDLE_WEBHOOK_SECRET: `pdl_ntfset_${secret()}`,
  PADDLE_API_URL: `http://127.0.0.1:${FAKES_PORT}/paddle`,
  WHATSAPP_TOKEN: `fake_${secret()}`,
  WHATSAPP_PHONE_NUMBER_ID: "100000000000001",
  WHATSAPP_CODE_TEMPLATE: "login_code",
  WHATSAPP_TEMPLATE_LANGUAGE: "en",
  WHATSAPP_API_URL: `http://127.0.0.1:${FAKES_PORT}/whatsapp`,
  ADMIN_EMAILS: "admin@looseends.test",
  MCP_TRUSTED_HOSTS: "",
  LEGAL_NAME: "Loose Ends Test Ltd",
  LEGAL_ADDRESS: "1 Test Street, Lisbon",
  SUPPORT_EMAIL: "support@looseends.test",
  // Site-wide daily limits are shared by every test; the limits spec checks them on its own, near these numbers.
  SIGNIN_EMAILS_PER_DAY: "100000",
  USER_EMAILS_PER_DAY: "100000",
  SYSTEM_EMAILS_ALERT: "100000",
  PHONE_CODES_PER_DAY: "100000",
  EVENTS_PER_DAY: "1000000",
  // Never look like a Vercel deployment: the fake service URLs are ignored there.
  VERCEL: "",
  VERCEL_ENV: "",
  VERCEL_URL: "",
  VERCEL_PROJECT_PRODUCTION_URL: "",
  NEXT_TELEMETRY_DISABLED: "1",
};

const children = [];
function run(cmd, args, opts = {}) {
  // Its own process group, so stopping it also stops what it started (npx → next → next-server).
  const child = spawn(cmd, args, { cwd: root, env, stdio: opts.stdio ?? "inherit", shell: false, detached: true });
  children.push(child);
  return child;
}
const exitCode = (child) => new Promise((resolve) => child.on("exit", (code, signal) => resolve(code ?? (signal ? 1 : 0))));
let fakes;
async function cleanup() {
  for (const c of children) {
    if (c.exitCode !== null) continue;
    try {
      process.kill(-c.pid, "SIGTERM");
    } catch {
      c.kill("SIGTERM");
    }
  }
  await fakes?.close();
}
process.on("SIGINT", async () => {
  await cleanup();
  process.exit(130);
});

try {
  // ---------- 2. schema ----------
  if ((await exitCode(run("node", ["scripts/migrate.mjs"]))) !== 0) throw new Error("migrations failed");

  // ---------- 3. fake services ----------
  fakes = await startFakes({
    port: FAKES_PORT,
    appUrl: APP_URL,
    resendKey: env.RESEND_API_KEY,
    paddleKey: env.PADDLE_API_KEY,
    paddleWebhookSecret: env.PADDLE_WEBHOOK_SECRET,
    whatsappToken: env.WHATSAPP_TOKEN,
    priceId: env.PADDLE_PRICE_ID,
  });

  // ---------- 4. the app: a production build, as deployed ----------
  if (process.env.E2E_SKIP_BUILD === "1" && existsSync(path.join(root, ".next", "BUILD_ID"))) {
    console.log("⏭  Reusing the last build (E2E_SKIP_BUILD=1)");
  } else {
    console.log("🔨 Building the app…");
    if ((await exitCode(run("npx", ["next", "build"]))) !== 0) throw new Error("build failed");
  }
  const serverLog = createWriteStream(path.join(results, "server.log"));
  const server = run("npx", ["next", "start", "-p", String(APP_PORT)], { stdio: ["ignore", "pipe", "pipe"] });
  server.stdout.pipe(serverLog);
  server.stderr.pipe(serverLog);
  let up = false;
  for (let i = 0; i < 120 && !up; i++) {
    if (server.exitCode !== null) throw new Error("the app stopped while starting; see e2e/.results/server.log");
    try {
      const res = await fetch(`${APP_URL}/api/health`);
      const health = await res.json();
      if (!health.ok) throw new Error(`the app's health check failed: ${JSON.stringify(health)}`);
      up = true;
    } catch (err) {
      if (String(err.message).startsWith("the app's")) throw err;
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  if (!up) throw new Error("the app didn't start within a minute; see e2e/.results/server.log");
  console.log(`🚀 App on ${APP_URL}, fakes on ${fakes.url}`);

  // ---------- 5. the tests ----------
  const testEnv = {
    E2E_BASE_URL: APP_URL,
    E2E_FAKES_URL: fakes.url,
    E2E_DATABASE_URL: DB_URL,
    E2E_CRON_SECRET: env.CRON_SECRET,
    E2E_ADMIN_EMAIL: "admin@looseends.test",
    E2E_PADDLE_WEBHOOK_SECRET: env.PADDLE_WEBHOOK_SECRET,
    E2E_ENCRYPTION_KEY: env.ENCRYPTION_KEY, // random per run; lets tests find per-network counters (hashed IPs)
    E2E_SERVER_LOG: path.join(results, "server.log"),
  };
  Object.assign(env, testEnv);
  const code = await exitCode(run("npx", ["playwright", "test", "-c", "e2e/playwright.config.ts", ...process.argv.slice(2)]));
  process.exitCode = code;
} catch (err) {
  console.error(`✖ ${err.message}`);
  process.exitCode = 1;
} finally {
  await cleanup();
}
