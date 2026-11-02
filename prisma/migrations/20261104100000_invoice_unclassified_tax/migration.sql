-- F2 (deployment gate 14.4, audit 2026-11-02): tax charged by an outlet WITHOUT a valid seller GSTIN
-- (supplyType UNREGISTERED). Such tax is never CGST / SGST / IGST, but it is charged on the bill and collected, so the
-- invoice must keep it. Before this column it lived only in "totalTax": the tax summary (the lines' CGST + SGST + IGST)
-- reported 0, and the accounting voucher of every such invoice did not balance. "unclassifiedTax" holds it on the
-- document and on each rate line; its treatment is the owner's / accountant's decision. GST-registered documents keep 0.
--
-- Prisma's table redefinition adds the column (every existing value is copied unchanged). Then documents issued before
-- this migration are filled from their own frozen figures only, and no other column is changed:
--   1. each document: unclassifiedTax = totalTax - CGST - SGST - IGST (exact)
--   2. each rate line of an UNREGISTERED invoice none of whose lines is filled yet: that rate's tax as the invoice
--      computed it (taxable x rate, to the paisa)
--   3. the rounding residue (document minus its lines) on the line with the largest tax, as services/invoicing.ts
--      rateLines does
-- Credit notes issued before the fix for UNREGISTERED invoices recorded 0 tax (the refunded tax went into their taxable
-- value); they keep exactly what they say. Forward-only and idempotent.

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_TaxInvoice" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "organizationId" TEXT NOT NULL,
    "outletId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "fiscalYear" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "sourceKey" TEXT NOT NULL,
    "originalInvoiceId" TEXT,
    "refundId" TEXT,
    "issuedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sellerName" TEXT NOT NULL,
    "sellerAddress" TEXT,
    "sellerGstin" TEXT,
    "sellerStateCode" TEXT,
    "buyerName" TEXT,
    "buyerGstin" TEXT,
    "placeOfSupply" TEXT,
    "supplyType" TEXT NOT NULL,
    "taxableValue" DECIMAL NOT NULL,
    "cgst" DECIMAL NOT NULL DEFAULT 0,
    "sgst" DECIMAL NOT NULL DEFAULT 0,
    "igst" DECIMAL NOT NULL DEFAULT 0,
    "totalTax" DECIMAL NOT NULL,
    "total" DECIMAL NOT NULL,
    "reason" TEXT,
    "createdById" TEXT,
    "unclassifiedTax" DECIMAL NOT NULL DEFAULT 0
);
INSERT INTO "new_TaxInvoice" ("buyerGstin", "buyerName", "cgst", "createdById", "fiscalYear", "id", "igst", "issuedAt", "kind", "number", "orderId", "organizationId", "originalInvoiceId", "outletId", "placeOfSupply", "reason", "refundId", "sellerAddress", "sellerGstin", "sellerName", "sellerStateCode", "seq", "sgst", "sourceKey", "supplyType", "taxableValue", "total", "totalTax") SELECT "buyerGstin", "buyerName", "cgst", "createdById", "fiscalYear", "id", "igst", "issuedAt", "kind", "number", "orderId", "organizationId", "originalInvoiceId", "outletId", "placeOfSupply", "reason", "refundId", "sellerAddress", "sellerGstin", "sellerName", "sellerStateCode", "seq", "sgst", "sourceKey", "supplyType", "taxableValue", "total", "totalTax" FROM "TaxInvoice";
DROP TABLE "TaxInvoice";
ALTER TABLE "new_TaxInvoice" RENAME TO "TaxInvoice";
CREATE UNIQUE INDEX "TaxInvoice_sourceKey_key" ON "TaxInvoice"("sourceKey");
CREATE INDEX "TaxInvoice_organizationId_outletId_issuedAt_idx" ON "TaxInvoice"("organizationId", "outletId", "issuedAt");
CREATE INDEX "TaxInvoice_orderId_idx" ON "TaxInvoice"("orderId");
CREATE UNIQUE INDEX "TaxInvoice_outletId_number_key" ON "TaxInvoice"("outletId", "number");
CREATE TABLE "new_TaxInvoiceLine" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "organizationId" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "ratePct" DECIMAL NOT NULL,
    "hsnSac" TEXT,
    "taxableValue" DECIMAL NOT NULL,
    "cgst" DECIMAL NOT NULL DEFAULT 0,
    "sgst" DECIMAL NOT NULL DEFAULT 0,
    "igst" DECIMAL NOT NULL DEFAULT 0,
    "unclassifiedTax" DECIMAL NOT NULL DEFAULT 0,
    CONSTRAINT "TaxInvoiceLine_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "TaxInvoice" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_TaxInvoiceLine" ("cgst", "hsnSac", "id", "igst", "invoiceId", "organizationId", "ratePct", "sgst", "taxableValue") SELECT "cgst", "hsnSac", "id", "igst", "invoiceId", "organizationId", "ratePct", "sgst", "taxableValue" FROM "TaxInvoiceLine";
DROP TABLE "TaxInvoiceLine";
ALTER TABLE "new_TaxInvoiceLine" RENAME TO "TaxInvoiceLine";
CREATE INDEX "TaxInvoiceLine_invoiceId_idx" ON "TaxInvoiceLine"("invoiceId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- Backfill 1: each document's own figures.
UPDATE "TaxInvoice"
SET "unclassifiedTax" = ROUND("totalTax" - "cgst" - "sgst" - "igst", 2)
WHERE "supplyType" = 'UNREGISTERED'
  AND "unclassifiedTax" = 0
  AND ROUND("totalTax" - "cgst" - "sgst" - "igst", 2) <> 0;

-- Backfill 2: each rate's tax as the invoice computed it (only invoices none of whose lines is filled yet).
UPDATE "TaxInvoiceLine"
SET "unclassifiedTax" = ROUND("taxableValue" * "ratePct" / 100.0, 2)
WHERE "unclassifiedTax" = 0
  AND "invoiceId" IN (
    SELECT h."id" FROM "TaxInvoice" h
    WHERE h."supplyType" = 'UNREGISTERED' AND h."kind" = 'INVOICE' AND h."unclassifiedTax" <> 0
      AND NOT EXISTS (SELECT 1 FROM "TaxInvoiceLine" x WHERE x."invoiceId" = h."id" AND x."unclassifiedTax" <> 0)
  );

-- Backfill 3: the rounding residue on the line with the largest tax (the lowest rate on a tie).
UPDATE "TaxInvoiceLine"
SET "unclassifiedTax" = ROUND("unclassifiedTax" + (
    SELECT h."unclassifiedTax" - (SELECT SUM(x."unclassifiedTax") FROM "TaxInvoiceLine" x WHERE x."invoiceId" = h."id")
    FROM "TaxInvoice" h WHERE h."id" = "TaxInvoiceLine"."invoiceId"
  ), 2)
WHERE "id" IN (
  SELECT (SELECT y."id" FROM "TaxInvoiceLine" y WHERE y."invoiceId" = h."id" ORDER BY y."unclassifiedTax" DESC, y."ratePct" ASC LIMIT 1)
  FROM "TaxInvoice" h
  WHERE h."supplyType" = 'UNREGISTERED' AND h."kind" = 'INVOICE'
    AND ROUND(h."unclassifiedTax" - (SELECT COALESCE(SUM(z."unclassifiedTax"), 0) FROM "TaxInvoiceLine" z WHERE z."invoiceId" = h."id"), 2) <> 0
);
