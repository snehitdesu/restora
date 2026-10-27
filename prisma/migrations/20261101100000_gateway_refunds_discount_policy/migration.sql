-- Financial integrity (production hardening, Batch 1): gateway refunds recorded before the gateway is called (payment.ts
-- refundPayment) and the per-organization staff discount policy (off until the Owner enforces it). Additive: two new tables.

-- CreateTable
CREATE TABLE "GatewayRefund" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "organizationId" TEXT NOT NULL,
    "outletId" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "amount" DECIMAL NOT NULL,
    "reason" TEXT NOT NULL,
    "idempotencyKey" TEXT,
    "gatewayKey" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "providerRef" TEXT,
    "refundId" TEXT,
    "lastError" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "attemptedAt" DATETIME,
    "actorId" TEXT,
    "resolvedById" TEXT,
    "resolvedAt" DATETIME,
    "resolutionNote" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "DiscountPolicy" (
    "organizationId" TEXT NOT NULL PRIMARY KEY,
    "enforced" BOOLEAN NOT NULL DEFAULT false,
    "cashierMaxPct" DECIMAL NOT NULL DEFAULT 5,
    "managerMaxPct" DECIMAL NOT NULL DEFAULT 20,
    "adminMaxPct" DECIMAL NOT NULL DEFAULT 100,
    "updatedById" TEXT,
    "updatedAt" DATETIME NOT NULL
);

-- CreateIndex
CREATE INDEX "GatewayRefund_paymentId_idx" ON "GatewayRefund"("paymentId");

-- CreateIndex
CREATE INDEX "GatewayRefund_organizationId_outletId_status_idx" ON "GatewayRefund"("organizationId", "outletId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "GatewayRefund_organizationId_idempotencyKey_key" ON "GatewayRefund"("organizationId", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "GatewayRefund_organizationId_gatewayKey_key" ON "GatewayRefund"("organizationId", "gatewayKey");

