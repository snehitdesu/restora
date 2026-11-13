-- V6 work item 3c (printer-aware printing, 58 / 80 mm): per-printer choice of double-size kitchen tickets.
-- Additive with a default: every existing printer keeps printing tickets exactly as before (double size on).

-- AlterTable
ALTER TABLE "Printer" ADD COLUMN     "kotDoubleSize" BOOLEAN NOT NULL DEFAULT true;
