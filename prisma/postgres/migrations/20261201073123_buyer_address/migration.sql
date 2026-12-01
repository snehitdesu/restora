-- Buyer address on Order and TaxInvoice (large bills to unregistered buyers, B2B bills)

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "buyerAddress" TEXT;

-- AlterTable
ALTER TABLE "TaxInvoice" ADD COLUMN     "buyerAddress" TEXT;

