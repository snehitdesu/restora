-- Public demo restaurant: Organization.isDemo; only the demo's audit and ledger rows may be deleted (owner decision 2026-12-01)

-- AlterTable
ALTER TABLE "Organization" ADD COLUMN "isDemo" BOOLEAN NOT NULL DEFAULT false;

-- The append-only guards: still refuse every UPDATE, and every DELETE except of the public demo restaurant's rows
-- (rebuilt every night). Same text as src/server/db/appendOnly.ts.
DROP TRIGGER IF EXISTS "AuditLog_append_only_delete";
CREATE TRIGGER "AuditLog_append_only_delete" BEFORE DELETE ON "AuditLog" WHEN NOT EXISTS (SELECT 1 FROM "Organization" WHERE "id" = OLD."organizationId" AND "isDemo" = 1) BEGIN SELECT RAISE(ABORT, 'AuditLog is append-only: a row cannot be removed'); END;
DROP TRIGGER IF EXISTS "InventoryLedger_append_only_delete";
CREATE TRIGGER "InventoryLedger_append_only_delete" BEFORE DELETE ON "InventoryLedger" WHEN NOT EXISTS (SELECT 1 FROM "Organization" WHERE "id" = OLD."organizationId" AND "isDemo" = 1) BEGIN SELECT RAISE(ABORT, 'InventoryLedger is append-only: a row cannot be removed'); END;
