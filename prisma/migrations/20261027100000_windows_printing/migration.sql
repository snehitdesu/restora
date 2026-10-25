-- Windows-installed printers (USB thermal printers on their Windows driver) in RESTORA Desktop, paper width per printer,
-- opt-in automatic receipts, and the print queue's automatic retries (docs/handover/epson-usb-printer-setup.md). Additive: new nullable /
-- defaulted columns and an index. Existing printers keep printing exactly as before (no automatic receipts unless the
-- owner switches them on); a printer set to 32 characters or fewer is taken to be 58 mm paper.

-- AlterTable
ALTER TABLE "Printer" ADD COLUMN "windowsPrinterName" TEXT;
ALTER TABLE "Printer" ADD COLUMN "paperWidthMm" INTEGER NOT NULL DEFAULT 80;
ALTER TABLE "Printer" ADD COLUMN "autoReceipt" BOOLEAN NOT NULL DEFAULT false;
UPDATE "Printer" SET "paperWidthMm" = 58 WHERE "width" <= 32;

-- AlterTable
ALTER TABLE "PrintJob" ADD COLUMN "nextAttemptAt" DATETIME;
ALTER TABLE "PrintJob" ADD COLUMN "claimedAt" DATETIME;
ALTER TABLE "PrintJob" ADD COLUMN "html" TEXT;

-- CreateIndex
CREATE INDEX "PrintJob_status_nextAttemptAt_idx" ON "PrintJob"("status", "nextAttemptAt");
