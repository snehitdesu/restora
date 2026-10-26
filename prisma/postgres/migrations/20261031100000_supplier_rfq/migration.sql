-- Supplier requests for quotation (Phase 4): the request, its lines, the suppliers asked, their quotations and per-line
-- awards, and the link from a purchase order to the request it carries out. Additive: new tables and one nullable column.

-- AlterTable
ALTER TABLE "PurchaseOrder" ADD COLUMN     "rfqId" TEXT;

-- CreateTable
CREATE TABLE "Rfq" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "outletId" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "title" TEXT,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "source" TEXT NOT NULL DEFAULT 'MANUAL',
    "indentId" TEXT,
    "quoteDeadline" TIMESTAMP(3),
    "expectedDelivery" TIMESTAMP(3),
    "deliveryTerms" TEXT,
    "requirements" TEXT,
    "notes" TEXT,
    "idempotencyKey" TEXT,
    "requestHash" TEXT,
    "createdById" TEXT,
    "issuedAt" TIMESTAMP(3),
    "issuedById" TEXT,
    "awardedAt" TIMESTAMP(3),
    "awardedById" TEXT,
    "closedAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "cancelReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Rfq_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RfqLine" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "rfqId" TEXT NOT NULL,
    "materialId" TEXT NOT NULL,
    "qty" DECIMAL(16,4) NOT NULL,
    "unitId" TEXT,
    "baseQty" DECIMAL(16,4) NOT NULL,
    "specification" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "RfqLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RfqSupplier" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "rfqId" TEXT NOT NULL,
    "vendorId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'INVITED',
    "sharedAt" TIMESTAMP(3),
    "sharedVia" TEXT,
    "sharedNote" TEXT,
    "sharedById" TEXT,
    "respondedAt" TIMESTAMP(3),
    "declinedReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RfqSupplier_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RfqQuote" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "rfqId" TEXT NOT NULL,
    "vendorId" TEXT NOT NULL,
    "reference" TEXT,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "validUntil" TIMESTAMP(3),
    "leadTimeDays" INTEGER,
    "paymentTerms" TEXT,
    "deliveryTerms" TEXT,
    "freight" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "discount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "notes" TEXT,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "recordedById" TEXT,
    "idempotencyKey" TEXT,
    "requestHash" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RfqQuote_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RfqQuoteLine" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "quoteId" TEXT NOT NULL,
    "rfqLineId" TEXT NOT NULL,
    "qty" DECIMAL(16,4) NOT NULL,
    "unitId" TEXT,
    "baseQty" DECIMAL(16,4) NOT NULL,
    "unitPrice" DECIMAL(16,6) NOT NULL,
    "baseRate" DECIMAL(16,6) NOT NULL,
    "taxPct" DECIMAL(7,4) NOT NULL DEFAULT 0,
    "discountPct" DECIMAL(7,4) NOT NULL DEFAULT 0,
    "notes" TEXT,

    CONSTRAINT "RfqQuoteLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RfqAward" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "rfqId" TEXT NOT NULL,
    "rfqLineId" TEXT NOT NULL,
    "quoteLineId" TEXT NOT NULL,
    "vendorId" TEXT NOT NULL,
    "qty" DECIMAL(16,4) NOT NULL,
    "unitId" TEXT,
    "baseQty" DECIMAL(16,4) NOT NULL,
    "rate" DECIMAL(16,6) NOT NULL,
    "taxPct" DECIMAL(7,4) NOT NULL DEFAULT 0,
    "reason" TEXT,
    "expiredOverride" BOOLEAN NOT NULL DEFAULT false,
    "overRequested" BOOLEAN NOT NULL DEFAULT false,
    "approvedById" TEXT,
    "poId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RfqAward_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Rfq_organizationId_outletId_status_idx" ON "Rfq"("organizationId", "outletId", "status");

-- CreateIndex
CREATE INDEX "Rfq_indentId_idx" ON "Rfq"("indentId");

-- CreateIndex
CREATE UNIQUE INDEX "Rfq_organizationId_idempotencyKey_key" ON "Rfq"("organizationId", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "Rfq_outletId_number_key" ON "Rfq"("outletId", "number");

-- CreateIndex
CREATE INDEX "RfqLine_rfqId_idx" ON "RfqLine"("rfqId");

-- CreateIndex
CREATE UNIQUE INDEX "RfqLine_rfqId_materialId_key" ON "RfqLine"("rfqId", "materialId");

-- CreateIndex
CREATE INDEX "RfqSupplier_organizationId_idx" ON "RfqSupplier"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "RfqSupplier_rfqId_vendorId_key" ON "RfqSupplier"("rfqId", "vendorId");

-- CreateIndex
CREATE INDEX "RfqQuote_organizationId_idx" ON "RfqQuote"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "RfqQuote_rfqId_vendorId_key" ON "RfqQuote"("rfqId", "vendorId");

-- CreateIndex
CREATE UNIQUE INDEX "RfqQuote_organizationId_idempotencyKey_key" ON "RfqQuote"("organizationId", "idempotencyKey");

-- CreateIndex
CREATE INDEX "RfqQuoteLine_rfqLineId_idx" ON "RfqQuoteLine"("rfqLineId");

-- CreateIndex
CREATE UNIQUE INDEX "RfqQuoteLine_quoteId_rfqLineId_key" ON "RfqQuoteLine"("quoteId", "rfqLineId");

-- CreateIndex
CREATE INDEX "RfqAward_rfqId_idx" ON "RfqAward"("rfqId");

-- CreateIndex
CREATE INDEX "RfqAward_poId_idx" ON "RfqAward"("poId");

-- CreateIndex
CREATE UNIQUE INDEX "RfqAward_rfqLineId_vendorId_key" ON "RfqAward"("rfqLineId", "vendorId");

-- AddForeignKey
ALTER TABLE "RfqLine" ADD CONSTRAINT "RfqLine_rfqId_fkey" FOREIGN KEY ("rfqId") REFERENCES "Rfq"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RfqSupplier" ADD CONSTRAINT "RfqSupplier_rfqId_fkey" FOREIGN KEY ("rfqId") REFERENCES "Rfq"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RfqQuote" ADD CONSTRAINT "RfqQuote_rfqId_fkey" FOREIGN KEY ("rfqId") REFERENCES "Rfq"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RfqQuoteLine" ADD CONSTRAINT "RfqQuoteLine_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "RfqQuote"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RfqQuoteLine" ADD CONSTRAINT "RfqQuoteLine_rfqLineId_fkey" FOREIGN KEY ("rfqLineId") REFERENCES "RfqLine"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RfqAward" ADD CONSTRAINT "RfqAward_rfqId_fkey" FOREIGN KEY ("rfqId") REFERENCES "Rfq"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RfqAward" ADD CONSTRAINT "RfqAward_rfqLineId_fkey" FOREIGN KEY ("rfqLineId") REFERENCES "RfqLine"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RfqAward" ADD CONSTRAINT "RfqAward_quoteLineId_fkey" FOREIGN KEY ("quoteLineId") REFERENCES "RfqQuoteLine"("id") ON DELETE CASCADE ON UPDATE CASCADE;

