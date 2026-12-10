import assert from "node:assert/strict";
import { EMAIL_POOL, PERSONAL, budgets, crossing, userEmailLimit, windowStart } from "./budget-rules";

// Defaults, and overrides that are whole numbers only.
const d = budgets({});
assert.equal(d.signinEmailsPerDay, 500);
assert.equal(d.phoneCodesPerDay, 100);
const o = budgets({ SIGNIN_EMAILS_PER_DAY: "80", USER_EMAILS_PER_DAY: " 40 ", PHONE_CODES_PER_DAY: "-5", EVENTS_PER_DAY: "1e9", SYSTEM_EMAILS_ALERT: "" });
assert.equal(o.signinEmailsPerDay, 80);
assert.equal(o.userEmailsPerDay, 40);
assert.equal(o.phoneCodesPerDay, 100, "negative ignored");
assert.equal(o.eventsPerDay, 20_000, "not a whole number ignored");
assert.equal(o.systemEmailsAlert, 500, "empty ignored");

// What people can trigger at will is never in the system pool; reminders and releases always are.
for (const k of ["login"] as const) assert.equal(EMAIL_POOL[k], "signin");
for (const k of ["contact_added", "claim_invite", "email_verification"] as const) assert.equal(EMAIL_POOL[k], "user");
for (const k of ["reminder", "release", "released_notice", "claim_pending", "renewal_reminder", "security_notice"] as const) assert.equal(EMAIL_POOL[k], "system");

// Subscribers get more room than free accounts; a lapsed subscription counts as free.
assert.equal(userEmailLimit("member"), PERSONAL.userEmailsMember);
assert.equal(userEmailLimit("none"), PERSONAL.userEmailsFree);
assert.equal(userEmailLimit("frozen"), PERSONAL.userEmailsFree);
assert.ok(PERSONAL.userEmailsFree >= 25 + 2, "a free account can still tell all 25 contacts and send a test reminder");

// Alerts fire once at 80% and once when first refused, also when a batch jumps past.
assert.equal(crossing(79, 100), null);
assert.equal(crossing(80, 100), "nearly");
assert.equal(crossing(81, 100), null);
assert.equal(crossing(100, 100), null);
assert.equal(crossing(101, 100), "reached");
assert.equal(crossing(102, 100), null);
assert.equal(crossing(85, 100, 10), "nearly");
assert.equal(crossing(105, 100, 10), "reached");
assert.equal(crossing(120, 100, 10), null);
assert.equal(crossing(1, 0), "reached");

// Windows are UTC days.
assert.equal(windowStart(86_400, Date.UTC(2026, 11, 10, 23, 59)).toISOString(), "2026-12-10T00:00:00.000Z");
assert.equal(windowStart(3600, Date.UTC(2026, 11, 10, 9, 30)).toISOString(), "2026-12-10T09:00:00.000Z");

console.log("budget-rules: ok");
