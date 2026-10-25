-- Windows-installed printers (USB thermal printers on their Windows driver) in RESTORA Desktop, paper width per printer,
-- opt-in automatic receipts, and the print queue's automatic retries (docs/handover/epson-usb-printer-setup.md). Additive: new nullable /
-- defaulted columns and an index. Existing printers keep printing exactly as before (no automatic receipts unless the
-- owner switches them on); a printer set to 32 characters or fewer is taken to be 58 mm paper.

-- AlterTable
ALTER TABLE "Printer" ADD COLUMN     "autoReceipt" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "paperWidthMm" INTEGER NOT NULL DEFAULT 80,
ADD COLUMN     "windowsPrinterName" TEXT;
UPDATE "Printer" SET "paperWidthMm" = 58 WHERE "width" <= 32;

-- AlterTable
ALTER TABLE "PrintJob" ADD COLUMN     "claimedAt" TIMESTAMP(3),
ADD COLUMN     "html" TEXT,
ADD COLUMN     "nextAttemptAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "PrintJob_status_nextAttemptAt_idx" ON "PrintJob"("status", "nextAttemptAt");
