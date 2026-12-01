-- Training (practice) outlets. Additive: one column with a default; every existing outlet stays a real outlet.

-- AlterTable
ALTER TABLE "Outlet" ADD COLUMN     "isTraining" BOOLEAN NOT NULL DEFAULT false;

