-- Owner Dashboard Slices 1B and 1C (approved engineering proposal, 2026-11-22): the operating calendar (planned
-- closures per outlet and business date) and daily net-sales targets (per weekday, with per-date overrides).
-- Additive: two new tables and their indexes; no existing table or row changes. Generated with prisma migrate diff.

-- CreateTable
CREATE TABLE "OutletClosure" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "outletId" TEXT NOT NULL,
    "businessDate" TIMESTAMP(3) NOT NULL,
    "reason" TEXT NOT NULL,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OutletClosure_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OutletSalesTarget" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "outletId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OutletSalesTarget_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "OutletClosure_organizationId_outletId_businessDate_idx" ON "OutletClosure"("organizationId", "outletId", "businessDate");

-- CreateIndex
CREATE UNIQUE INDEX "OutletClosure_outletId_businessDate_key" ON "OutletClosure"("outletId", "businessDate");

-- CreateIndex
CREATE INDEX "OutletSalesTarget_organizationId_outletId_idx" ON "OutletSalesTarget"("organizationId", "outletId");

-- CreateIndex
CREATE UNIQUE INDEX "OutletSalesTarget_outletId_key_key" ON "OutletSalesTarget"("outletId", "key");

