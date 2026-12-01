-- Public demo restaurant: Organization.isDemo; only the demo's audit and ledger rows may be deleted (owner decision 2026-12-01)

-- AlterTable
ALTER TABLE "Organization" ADD COLUMN     "isDemo" BOOLEAN NOT NULL DEFAULT false;

-- The append-only guards: still refuse every UPDATE and TRUNCATE, and every DELETE except of the public demo
-- restaurant's rows (rebuilt every night).
CREATE OR REPLACE FUNCTION restora_refuse_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND EXISTS (SELECT 1 FROM "Organization" WHERE "id" = OLD."organizationId" AND "isDemo") THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION '% is append-only: % is not allowed', TG_TABLE_NAME, TG_OP USING ERRCODE = 'integrity_constraint_violation';
END;
$$;
