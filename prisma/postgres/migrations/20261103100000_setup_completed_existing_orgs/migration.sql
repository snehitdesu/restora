-- One-time backfill for Organization.setupCompleted (added by 20261101092558_add_organization_setup_completed,
-- default false). PostgreSQL twin of the SQLite migration of the same name: an organization that ALREADY HAS A
-- MENU when this migration runs was operating before the onboarding feature and is marked set up; one without
-- menu items stays not set up. Organizations created afterwards start false (column default). Forward-only;
-- idempotent; changes no other column.

-- Backfill
UPDATE "Organization" SET "setupCompleted" = true
WHERE "setupCompleted" = false
  AND EXISTS (SELECT 1 FROM "MenuItem" WHERE "MenuItem"."organizationId" = "Organization"."id");
