-- rc.10 offline billing, slice 1: a counter (print station) gets its own offline invoice series (docs/rc10-offline-billing-plan.md)

-- AlterTable
ALTER TABLE "PrintStation" ADD COLUMN     "offlineEnabledAt" TIMESTAMP(3),
ADD COLUMN     "offlineLastSyncAt" TIMESTAMP(3),
ADD COLUMN     "offlinePending" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "offlineSeries" TEXT,
ADD COLUMN     "offlineSince" TIMESTAMP(3);

-- CreateIndex
CREATE UNIQUE INDEX "PrintStation_outletId_offlineSeries_key" ON "PrintStation"("outletId", "offlineSeries");
