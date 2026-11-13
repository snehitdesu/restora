-- V6 work item 3b (KOT printing): the round a kitchen ticket was sent in. Every call that sends an order's unsent lines
-- to the kitchen (kot.createKOTsForOrder) creates one ticket per station and numbers that batch: 1 for the first send,
-- 2 for the next, and so on. The printed ticket says "NEW ORDER" or "ADD-ON: ROUND n" from it.
-- Additive and nullable: tickets made before this migration keep NULL, and the print falls back to their creation order.

-- AlterTable
ALTER TABLE "Kot" ADD COLUMN     "round" INTEGER;
