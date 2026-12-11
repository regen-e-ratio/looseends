import { defineConfig, devices } from "@playwright/test";

/**
 * Started by e2e/run.mjs (npm run test:e2e), which prepares the database, the fake services and the app first.
 * Projects:
 * - desktop: every spec except the ones that change site-wide state
 * - mobile:  the specs tagged @mobile, on a phone-sized touch screen
 * - global:  site-wide limits and the daily job's site-wide effects; runs last, one test at a time
 * Set E2E_BROWSERS=all to also run desktop in Firefox and WebKit (after `npx playwright install firefox webkit`).
 */
const allBrowsers = process.env.E2E_BROWSERS === "all";

export default defineConfig({
  testDir: "./specs",
  outputDir: "./.results/artifacts",
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: true,
  workers: Number(process.env.E2E_WORKERS || 4),
  retries: 0,
  forbidOnly: true,
  reporter: [["list"], ["html", { outputFolder: "./.results/report", open: "never" }]],
  use: {
    baseURL: process.env.E2E_BASE_URL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "off",
    locale: "en-GB",
    timezoneId: "Europe/Lisbon",
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 900 } }, grepInvert: /@global/ },
    { name: "mobile", use: { ...devices["Pixel 7"] }, grep: /@mobile/, grepInvert: /@global/ },
    ...(allBrowsers
      ? [
          { name: "firefox", use: { ...devices["Desktop Firefox"] }, grepInvert: /@global/ },
          { name: "webkit", use: { ...devices["Desktop Safari"] }, grepInvert: /@global/ },
        ]
      : []),
    { name: "global", use: { ...devices["Desktop Chrome"] }, grep: /@global/, fullyParallel: false, workers: 1, dependencies: ["desktop", "mobile"] },
  ],
});
