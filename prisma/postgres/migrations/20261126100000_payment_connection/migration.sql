-- Per-restaurant payments: the payment connection that created an online payment, so confirming,
-- refunding and reconciling use the same restaurant's account. Additive: one nullable column.
-- Existing rows are untouched (all NULL; they are resolved by the app-wide adapter as before).

-- AlterTable
ALTER TABLE "Payment" ADD COLUMN     "connectionId" TEXT;
