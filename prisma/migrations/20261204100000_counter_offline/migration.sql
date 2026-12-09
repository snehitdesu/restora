-- rc.10 offline billing, slice 1: a counter (print station) gets its own offline invoice series (docs/rc10-offline-billing-plan.md)

-- AlterTable
ALTER TABLE "PrintStation" ADD COLUMN "offlineSeries" TEXT;
ALTER TABLE "PrintStation" ADD COLUMN "offlineEnabledAt" DATETIME;
ALTER TABLE "PrintStation" ADD COLUMN "offlineLastSyncAt" DATETIME;
ALTER TABLE "PrintStation" ADD COLUMN "offlinePending" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "PrintStation" ADD COLUMN "offlineSince" DATETIME;

-- CreateIndex
CREATE UNIQUE INDEX "PrintStation_outletId_offlineSeries_key" ON "PrintStation"("outletId", "offlineSeries");
