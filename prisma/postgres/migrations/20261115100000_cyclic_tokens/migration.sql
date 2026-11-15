-- Cyclic customer tokens (docs/v6/ORDER_TOKEN_NUMBERING_SPECIFICATION.md §8): an outlet may number tokens in a
-- configured range that loops (1..30, 1..30 …); the per-business-day series stays available as a setting.
--  - Outlet.tokenMode (CYCLIC | DAILY, default CYCLIC), tokenRangeMin / tokenRangeMax (default 1–30): every outlet,
--    existing ones included, numbers tokens 1–30 in a loop until an administrator changes it. The first cyclic token at
--    an outlet holds the numbers of that day's live orders first (orderToken.ts), so an upgrade mid-day repeats none.
--  - Order.activeTokenId / tokenReleasedAt: the held number of a live order in cyclic mode, and when it was released.
--  - ActiveToken: one row per held number, unique per outlet, so two live orders can never hold the same token.
--  - The cyclic cursor is an InvoiceSequence row (kind ORDER_TOKEN_CYCLE, period ALL), created on first use.
-- Additive: new defaulted / nullable columns, one table, two indexes. Existing rows are not changed.
-- Mirrors prisma/migrations/20261115100000_cyclic_tokens.

-- AlterTable
ALTER TABLE "Outlet" ADD COLUMN     "tokenMode" TEXT NOT NULL DEFAULT 'CYCLIC',
ADD COLUMN     "tokenRangeMax" INTEGER NOT NULL DEFAULT 30,
ADD COLUMN     "tokenRangeMin" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "activeTokenId" TEXT,
ADD COLUMN     "tokenReleasedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "ActiveToken" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "outletId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ActiveToken_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ActiveToken_outletId_number_key" ON "ActiveToken"("outletId", "number");

-- CreateIndex
CREATE INDEX "Order_activeTokenId_idx" ON "Order"("activeTokenId");

