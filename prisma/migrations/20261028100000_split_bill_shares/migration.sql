-- Split billing on RESTORA Desktop: equal-share labels on payments ("Share 2 of 4") and the cash handed over for a payment
-- (change on one share, shown on its payment acknowledgment). Additive: three nullable columns. Existing payments keep
-- every value they had and read as ordinary, unlabelled payments.

-- AlterTable
ALTER TABLE "Payment" ADD COLUMN "shareIndex" INTEGER;
ALTER TABLE "Payment" ADD COLUMN "shareCount" INTEGER;
ALTER TABLE "Payment" ADD COLUMN "tendered" DECIMAL;
