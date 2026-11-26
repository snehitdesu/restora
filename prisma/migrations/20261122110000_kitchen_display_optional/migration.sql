-- Owner request (2026-11-22): restaurants without a kitchen display screen run the POS with printed kitchen tickets
-- only. Per outlet: Settings -> Outlets -> Edit -> "Kitchen display screen".
-- Additive: every existing outlet keeps the kitchen display (DEFAULT true), so nothing changes until a manager turns it
-- off. With it off, tickets are still created and printed, and are closed by the system when the order is paid
-- (services/kitchenDisplay.ts).
-- The SQLite and PostgreSQL copies of this file are identical.
ALTER TABLE "Outlet" ADD COLUMN "kdsEnabled" BOOLEAN NOT NULL DEFAULT true;
