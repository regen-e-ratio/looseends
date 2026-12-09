-- Claim mode gives the owner at least 7 days to reject a request (CLAIM_MIN_GRACE_DAYS in src/lib/config.ts).
-- Switches already set to fewer days in claim mode move up to 7; a pending claim only gets more time.
UPDATE "users" SET "grace_period_days" = 7 WHERE "switch_mode" = 'claim' AND "grace_period_days" < 7;
