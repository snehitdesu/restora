-- Indexes so the dashboard stays fast with a year of orders, refunds, stock movements and print jobs

-- CreateIndex
CREATE INDEX "Order_organizationId_outletId_paidAt_idx" ON "Order"("organizationId", "outletId", "paidAt");

-- CreateIndex
CREATE INDEX "Refund_organizationId_outletId_createdAt_idx" ON "Refund"("organizationId", "outletId", "createdAt");

-- CreateIndex
CREATE INDEX "InventoryLedger_organizationId_outletId_txnType_createdAt_idx" ON "InventoryLedger"("organizationId", "outletId", "txnType", "createdAt");

-- CreateIndex
CREATE INDEX "PrintJob_organizationId_outletId_status_createdAt_idx" ON "PrintJob"("organizationId", "outletId", "status", "createdAt");

