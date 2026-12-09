-- Service, packaging and delivery charge lines (owner 2026-12-01; CA pack G2)

-- AlterTable
ALTER TABLE "Order" ADD COLUMN "chargeChoices" TEXT;

-- CreateTable
CREATE TABLE "OutletCharge" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "organizationId" TEXT NOT NULL,
    "outletId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "value" DECIMAL NOT NULL,
    "taxPct" DECIMAL NOT NULL DEFAULT 5,
    "hsnSac" TEXT,
    "channels" TEXT NOT NULL,
    "auto" BOOLEAN NOT NULL DEFAULT false,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "updatedById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- AlterTable (columns only: no table rebuild on installed desktops)
ALTER TABLE "OrderItem" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'ITEM';
ALTER TABLE "OrderItem" ADD COLUMN "chargeKind" TEXT;

-- CreateIndex
CREATE INDEX "OutletCharge_organizationId_outletId_idx" ON "OutletCharge"("organizationId", "outletId");

-- CreateIndex
CREATE UNIQUE INDEX "OutletCharge_outletId_kind_key" ON "OutletCharge"("outletId", "kind");

