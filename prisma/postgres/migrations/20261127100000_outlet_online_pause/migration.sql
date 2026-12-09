-- Owner's pause switch for online ordering and guest payments at one outlet. Additive: one column with a
-- default, so every existing outlet stays open for online ordering exactly as before.

-- AlterTable
ALTER TABLE "Outlet" ADD COLUMN     "onlineOrderingPaused" BOOLEAN NOT NULL DEFAULT false;
