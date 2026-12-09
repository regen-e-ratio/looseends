import assert from "node:assert/strict";
import { advise, campaignState, costPer, formatMoney, isIsoDate, parseMoney, pct, suggestCampaignKey, toTrackValue, trackingLink } from "./marketing-rules";

assert.equal(toTrackValue("  Reddit B / PF "), "reddit-b-pf");
assert.equal(toTrackValue("2026-12_investors.test"), "2026-12_investors.test");
assert.equal(toTrackValue("---"), null);
assert.equal(toTrackValue("ÄÖ"), null);
assert.equal(toTrackValue("a".repeat(100))?.length, 80);

assert.equal(
  trackingLink("https://www.looseends.life/", { audience: "investors", variant: "b", source: "reddit", campaign: "2026-12-investors-test", content: "reddit-b-pf" }),
  "https://www.looseends.life/for/investors/b?utm_source=reddit&utm_medium=paid&utm_campaign=2026-12-investors-test&utm_content=reddit-b-pf",
);

assert.equal(parseMoney("12.50"), 1250);
assert.equal(parseMoney("12,50"), 1250);
assert.equal(parseMoney("$1,000"), 100000);
assert.equal(parseMoney("1.000,25"), 100025);
assert.equal(parseMoney("40"), 4000);
assert.equal(parseMoney("0"), null);
assert.equal(parseMoney("-5"), null);
assert.equal(parseMoney("abc"), null);
assert.equal(parseMoney("1.234"), null);

assert.equal(formatMoney(4000), "$40");
assert.equal(formatMoney(123456, "EUR"), "€1,234.56");
assert.equal(formatMoney(null), "—");
assert.equal(costPer(10000, 4), 2500);
assert.equal(costPer(10000, 0), null);
assert.equal(pct(3, 200), "1.5%");
assert.equal(pct(30, 200), "15%");
assert.equal(pct(1, 0), "—");

assert.equal(campaignState("2026-12-10", "2027-01-07", "2026-12-09"), "planned");
assert.equal(campaignState("2026-12-10", "2027-01-07", "2026-12-10"), "running");
assert.equal(campaignState("2026-12-10", "2027-01-07", "2027-01-07"), "running");
assert.equal(campaignState("2026-12-10", "2027-01-07", "2027-01-08"), "ended");
assert.equal(campaignState("2026-12-10", null, "2030-01-01"), "running");

assert.ok(isIsoDate("2026-02-28"));
assert.ok(!isIsoDate("2026-02-30"));
assert.ok(!isIsoDate("26-02-01"));

// The decision rules
assert.equal(advise({ spendCents: 4000, visits: 80, signups: 0, activated: 0 }).tone, "red");
assert.equal(advise({ spendCents: 3000, visits: 200, signups: 2, activated: 1 }).tone, "amber");
assert.match(advise({ spendCents: 3000, visits: 200, signups: 2, activated: 1 }).text, /landing design/);
assert.match(advise({ spendCents: 9000, visits: 100, signups: 9, activated: 1 }).text, /targeting/);
assert.deepEqual(advise({ spendCents: 9000, visits: 100, signups: 9, activated: 4 }), { tone: "green", text: "$22.50 per activated user." });
assert.equal(advise({ spendCents: 500, visits: 10, signups: 0, activated: 0 }).text, "Too early to tell.");

assert.equal(suggestCampaignKey("investors", "test", new Date("2026-12-09T00:00:00Z")), "2026-12-investors-test");

console.log("marketing-rules: ok");
