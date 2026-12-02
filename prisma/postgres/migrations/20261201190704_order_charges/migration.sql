-- Service, packaging and delivery charge lines (owner 2026-12-01; CA pack G2)

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "chargeChoices" TEXT;

-- AlterTable
ALTER TABLE "OrderItem" ADD COLUMN     "chargeKind" TEXT,
ADD COLUMN     "kind" TEXT NOT NULL DEFAULT 'ITEM';

-- CreateTable
CREATE TABLE "OutletCharge" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "outletId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "value" DECIMAL(14,2) NOT NULL,
    "taxPct" DECIMAL(7,4) NOT NULL DEFAULT 5,
    "hsnSac" TEXT,
    "channels" TEXT NOT NULL,
    "auto" BOOLEAN NOT NULL DEFAULT false,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OutletCharge_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "OutletCharge_organizationId_outletId_idx" ON "OutletCharge"("organizationId", "outletId");

-- CreateIndex
CREATE UNIQUE INDEX "OutletCharge_outletId_kind_key" ON "OutletCharge"("outletId", "kind");

