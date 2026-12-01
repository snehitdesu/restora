-- Owner refund limit on DiscountPolicy (owner decision 2026-12-01)

-- AlterTable
ALTER TABLE "DiscountPolicy" ADD COLUMN     "refundLimit" DECIMAL(14,2);

