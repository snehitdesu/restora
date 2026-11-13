-- Customer order tokens and per-outlet kitchen ticket counters (acceptance 2026-11-13: token numbering, defect ACC-D3).
--  - Outlet.tokenPrefix: token prefix (default: none). The business date of a token comes from the outlet's business-day
--    calendar (OutletDayRule, migration 20261113110000_business_day_rules).
--  - Order.tokenNo / tokenDate / token: the token issued when the order is confirmed (indexed; a split bill shares its
--    order's token, so the index is not unique: each token is issued once by its counter).
--  - InvoiceSequence becomes the outlet's document counter table. KOT numbers no longer come from the server-wide
--    sequence "kot_number_seq" (shared by every outlet of every restaurant on the server: ACC-D3) but from a KOT row per
--    outlet, seeded here from that outlet's highest ticket number so numbering continues without reuse. Tokens come
--    from an ORDER_TOKEN row per outlet and business day.
--  - "kot_number_seq" is left in place, unused, so that the previous release still runs after a rollback.
-- Additive: new nullable / defaulted columns, one index, counter rows. Existing orders keep no token.

-- AlterTable
ALTER TABLE "Outlet" ADD COLUMN     "tokenPrefix" TEXT;

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "tokenNo" INTEGER,
ADD COLUMN     "tokenDate" TEXT,
ADD COLUMN     "token" TEXT;

-- CreateIndex
CREATE INDEX "Order_outletId_tokenDate_tokenNo_idx" ON "Order"("outletId", "tokenDate", "tokenNo");

-- Seed the KOT counters: one row per outlet that has tickets, continuing from its highest number.
INSERT INTO "InvoiceSequence" ("id", "organizationId", "outletId", "fiscalYear", "kind", "lastNumber", "updatedAt")
SELECT 'kotseq_' || "outletId", MAX("organizationId"), "outletId", 'ALL', 'KOT', MAX("number"), (now() AT TIME ZONE 'UTC')
FROM "Kot" GROUP BY "outletId";
