-- Customer order tokens and per-outlet kitchen ticket counters (acceptance 2026-11-13: token numbering, defect ACC-D3).
--  - Outlet.tokenPrefix: token prefix (default: none). The business date of a token comes from the outlet's business-day
--    calendar (OutletDayRule, migration 20261113110000_business_day_rules).
--  - Order.tokenNo / tokenDate / token: the token issued when the order is confirmed (indexed; a split bill shares its
--    order's token, so the index is not unique: each token is issued once by its counter).
--  - InvoiceSequence becomes the outlet's document counter table: KOT numbers now come from a KOT row per outlet
--    (seeded here from the highest existing ticket number, so numbering continues without reuse) and tokens from an
--    ORDER_TOKEN row per outlet and business day.
-- Additive: new nullable / defaulted columns, one index, counter rows. Existing orders keep no token.

-- AlterTable
ALTER TABLE "Outlet" ADD COLUMN "tokenPrefix" TEXT;

-- AlterTable
ALTER TABLE "Order" ADD COLUMN "tokenNo" INTEGER;
ALTER TABLE "Order" ADD COLUMN "tokenDate" TEXT;
ALTER TABLE "Order" ADD COLUMN "token" TEXT;

-- CreateIndex
CREATE INDEX "Order_outletId_tokenDate_tokenNo_idx" ON "Order"("outletId", "tokenDate", "tokenNo");

-- Seed the KOT counters: one row per outlet that has tickets, continuing from its highest number.
INSERT INTO "InvoiceSequence" ("id", "organizationId", "outletId", "fiscalYear", "kind", "lastNumber", "updatedAt")
SELECT 'kotseq_' || "outletId", MAX("organizationId"), "outletId", 'ALL', 'KOT', MAX("number"), CURRENT_TIMESTAMP
FROM "Kot" GROUP BY "outletId";
