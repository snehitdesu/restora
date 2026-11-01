-- Owner onboarding flag (src/server/services/setup.ts, src/lib/auth/setupCheck.ts). PostgreSQL twin of the
-- SQLite migration of the same name. Additive; existing organizations read as not set up (same as SQLite).

-- AlterTable
ALTER TABLE "Organization" ADD COLUMN     "setupCompleted" BOOLEAN NOT NULL DEFAULT false;
