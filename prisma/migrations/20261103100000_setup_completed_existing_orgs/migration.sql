-- One-time backfill for Organization.setupCompleted (added by 20261101092558_add_organization_setup_completed,
-- default false). An organization that ALREADY HAS A MENU when this migration runs was operating before the
-- onboarding feature: it is marked set up, so its owner is not forced into /setup (whose menu import refuses a
-- non-empty menu anyway). An organization without menu items stays not set up and gets onboarding.
-- Organizations created after this migration are never touched: they start false (column default) until the
-- owner completes setup (POST /api/setup/complete). Forward-only; idempotent; changes no other column.

-- Backfill
UPDATE "Organization" SET "setupCompleted" = 1
WHERE "setupCompleted" = 0
  AND EXISTS (SELECT 1 FROM "MenuItem" WHERE "MenuItem"."organizationId" = "Organization"."id");
