-- F2 (deployment gate 14.4, audit 2026-11-02): tax charged by an outlet WITHOUT a valid seller GSTIN
-- (supplyType UNREGISTERED). Such tax is never CGST / SGST / IGST, but it is charged on the bill and collected, so the
-- invoice must keep it. Before this column it lived only in "totalTax": the tax summary (the lines' CGST + SGST + IGST)
-- reported 0, and the accounting voucher of every such invoice did not balance. "unclassifiedTax" holds it on the
-- document and on each rate line; its treatment is the owner's / accountant's decision. GST-registered documents keep 0.
--
-- The column is added with default 0 (no existing value changes). Then documents issued before this migration are
-- filled from their own frozen figures only, and no other column is changed:
--   1. each document: unclassifiedTax = totalTax - CGST - SGST - IGST (exact)
--   2. each rate line of an UNREGISTERED invoice none of whose lines is filled yet: that rate's tax as the invoice
--      computed it (taxable x rate, to the paisa)
--   3. the rounding residue (document minus its lines) on the line with the largest tax, as services/invoicing.ts
--      rateLines does
-- Credit notes issued before the fix for UNREGISTERED invoices recorded 0 tax (the refunded tax went into their taxable
-- value); they keep exactly what they say. Forward-only and idempotent. Same statements as the SQLite migration.

-- AlterTable
ALTER TABLE "TaxInvoice" ADD COLUMN     "unclassifiedTax" DECIMAL(14,2) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "TaxInvoiceLine" ADD COLUMN     "unclassifiedTax" DECIMAL(14,2) NOT NULL DEFAULT 0;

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
