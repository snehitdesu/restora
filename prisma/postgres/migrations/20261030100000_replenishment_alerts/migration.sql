-- Replenishment on RESTORA Desktop: a supplier's minimum order quantity and order multiple on its material link (in the
-- material's order unit; null = no rule), and the alert state the hourly re-evaluation keeps per (outlet, material) so
-- staff are told once, again only on escalation, and never while snoozed. Additive: two nullable columns and a new table.

-- AlterTable
ALTER TABLE "VendorMaterial" ADD COLUMN     "minOrderQty" DECIMAL(16,4),
ADD COLUMN     "orderMultiple" DECIMAL(16,4);

-- CreateTable
CREATE TABLE "ReplenishmentAlert" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "outletId" TEXT NOT NULL,
    "materialId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "priority" TEXT NOT NULL,
    "notifiedPriority" TEXT,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastEvaluatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastNotifiedAt" TIMESTAMP(3),
    "snoozedUntil" TIMESTAMP(3),
    "snoozedPriority" TEXT,
    "snoozedById" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReplenishmentAlert_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ReplenishmentAlert_organizationId_outletId_status_idx" ON "ReplenishmentAlert"("organizationId", "outletId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ReplenishmentAlert_outletId_materialId_key" ON "ReplenishmentAlert"("outletId", "materialId");
