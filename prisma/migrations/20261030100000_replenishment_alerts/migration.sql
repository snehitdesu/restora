-- Replenishment on RESTORA Desktop: a supplier's minimum order quantity and order multiple on its material link (in the
-- material's order unit; null = no rule), and the alert state the hourly re-evaluation keeps per (outlet, material) so
-- staff are told once, again only on escalation, and never while snoozed. Additive: two nullable columns and a new table.

-- AlterTable
ALTER TABLE "VendorMaterial" ADD COLUMN "minOrderQty" DECIMAL;
ALTER TABLE "VendorMaterial" ADD COLUMN "orderMultiple" DECIMAL;

-- CreateTable
CREATE TABLE "ReplenishmentAlert" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "organizationId" TEXT NOT NULL,
    "outletId" TEXT NOT NULL,
    "materialId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "priority" TEXT NOT NULL,
    "notifiedPriority" TEXT,
    "firstSeenAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastEvaluatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastNotifiedAt" DATETIME,
    "snoozedUntil" DATETIME,
    "snoozedPriority" TEXT,
    "snoozedById" TEXT,
    "resolvedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateIndex
CREATE INDEX "ReplenishmentAlert_organizationId_outletId_status_idx" ON "ReplenishmentAlert"("organizationId", "outletId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ReplenishmentAlert_outletId_materialId_key" ON "ReplenishmentAlert"("outletId", "materialId");
