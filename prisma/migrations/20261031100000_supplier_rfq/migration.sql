-- Supplier requests for quotation (Phase 4): the request, its lines, the suppliers asked, their quotations and per-line
-- awards, and the link from a purchase order to the request it carries out. Additive: new tables and one nullable column.

-- AlterTable
ALTER TABLE "PurchaseOrder" ADD COLUMN "rfqId" TEXT;

-- CreateTable
CREATE TABLE "Rfq" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "organizationId" TEXT NOT NULL,
    "outletId" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "title" TEXT,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "source" TEXT NOT NULL DEFAULT 'MANUAL',
    "indentId" TEXT,
    "quoteDeadline" DATETIME,
    "expectedDelivery" DATETIME,
    "deliveryTerms" TEXT,
    "requirements" TEXT,
    "notes" TEXT,
    "idempotencyKey" TEXT,
    "requestHash" TEXT,
    "createdById" TEXT,
    "issuedAt" DATETIME,
    "issuedById" TEXT,
    "awardedAt" DATETIME,
    "awardedById" TEXT,
    "closedAt" DATETIME,
    "cancelledAt" DATETIME,
    "cancelReason" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "RfqLine" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "organizationId" TEXT NOT NULL,
    "rfqId" TEXT NOT NULL,
    "materialId" TEXT NOT NULL,
    "qty" DECIMAL NOT NULL,
    "unitId" TEXT,
    "baseQty" DECIMAL NOT NULL,
    "specification" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "RfqLine_rfqId_fkey" FOREIGN KEY ("rfqId") REFERENCES "Rfq" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "RfqSupplier" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "organizationId" TEXT NOT NULL,
    "rfqId" TEXT NOT NULL,
    "vendorId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'INVITED',
    "sharedAt" DATETIME,
    "sharedVia" TEXT,
    "sharedNote" TEXT,
    "sharedById" TEXT,
    "respondedAt" DATETIME,
    "declinedReason" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "RfqSupplier_rfqId_fkey" FOREIGN KEY ("rfqId") REFERENCES "Rfq" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "RfqQuote" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "organizationId" TEXT NOT NULL,
    "rfqId" TEXT NOT NULL,
    "vendorId" TEXT NOT NULL,
    "reference" TEXT,
    "receivedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "validUntil" DATETIME,
    "leadTimeDays" INTEGER,
    "paymentTerms" TEXT,
    "deliveryTerms" TEXT,
    "freight" DECIMAL NOT NULL DEFAULT 0,
    "discount" DECIMAL NOT NULL DEFAULT 0,
    "notes" TEXT,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "recordedById" TEXT,
    "idempotencyKey" TEXT,
    "requestHash" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "RfqQuote_rfqId_fkey" FOREIGN KEY ("rfqId") REFERENCES "Rfq" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "RfqQuoteLine" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "organizationId" TEXT NOT NULL,
    "quoteId" TEXT NOT NULL,
    "rfqLineId" TEXT NOT NULL,
    "qty" DECIMAL NOT NULL,
    "unitId" TEXT,
    "baseQty" DECIMAL NOT NULL,
    "unitPrice" DECIMAL NOT NULL,
    "baseRate" DECIMAL NOT NULL,
    "taxPct" DECIMAL NOT NULL DEFAULT 0,
    "discountPct" DECIMAL NOT NULL DEFAULT 0,
    "notes" TEXT,
    CONSTRAINT "RfqQuoteLine_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "RfqQuote" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "RfqQuoteLine_rfqLineId_fkey" FOREIGN KEY ("rfqLineId") REFERENCES "RfqLine" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "RfqAward" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "organizationId" TEXT NOT NULL,
    "rfqId" TEXT NOT NULL,
    "rfqLineId" TEXT NOT NULL,
    "quoteLineId" TEXT NOT NULL,
    "vendorId" TEXT NOT NULL,
    "qty" DECIMAL NOT NULL,
    "unitId" TEXT,
    "baseQty" DECIMAL NOT NULL,
    "rate" DECIMAL NOT NULL,
    "taxPct" DECIMAL NOT NULL DEFAULT 0,
    "reason" TEXT,
    "expiredOverride" BOOLEAN NOT NULL DEFAULT false,
    "overRequested" BOOLEAN NOT NULL DEFAULT false,
    "approvedById" TEXT,
    "poId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "RfqAward_rfqId_fkey" FOREIGN KEY ("rfqId") REFERENCES "Rfq" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "RfqAward_rfqLineId_fkey" FOREIGN KEY ("rfqLineId") REFERENCES "RfqLine" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "RfqAward_quoteLineId_fkey" FOREIGN KEY ("quoteLineId") REFERENCES "RfqQuoteLine" ("id") ON DELETE CASCADE ON UPDATE CASCADE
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

