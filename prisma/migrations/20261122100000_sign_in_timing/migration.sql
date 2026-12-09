-- Owner request (2026-11-22): the Owner chooses how long a signed-in screen may sit unused before RESTORA signs it out,
-- and whether enrolled counters lock themselves (PIN to resume) after a few idle minutes. Settings -> Security.
-- Additive and nullable: NULL keeps today's behaviour (the deployment's idle sign-out, default 15 minutes; counters
-- never lock by themselves). No existing row changes. Allowed values are enforced by auth/signInTiming.ts.
-- The SQLite and PostgreSQL copies of this file are identical.
ALTER TABLE "Organization" ADD COLUMN "sessionIdleMinutes" INTEGER;
ALTER TABLE "Organization" ADD COLUMN "autoLockMinutes" INTEGER;
