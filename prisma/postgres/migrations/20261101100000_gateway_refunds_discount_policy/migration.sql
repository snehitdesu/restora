-- Financial integrity (production hardening, Batch 1): gateway refunds recorded before the gateway is called (payment.ts
-- refundPayment) and the per-organization staff discount policy (off until the Owner enforces it). Additive: two new tables.

-- CreateTable
CREATE TABLE "GatewayRefund" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "outletId" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "reason" TEXT NOT NULL,
    "idempotencyKey" TEXT,
    "gatewayKey" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "providerRef" TEXT,
    "refundId" TEXT,
    "lastError" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "attemptedAt" TIMESTAMP(3),
    "actorId" TEXT,
    "resolvedById" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "resolutionNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GatewayRefund_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DiscountPolicy" (
    "organizationId" TEXT NOT NULL,
    "enforced" BOOLEAN NOT NULL DEFAULT false,
    "cashierMaxPct" DECIMAL(7,4) NOT NULL DEFAULT 5,
    "managerMaxPct" DECIMAL(7,4) NOT NULL DEFAULT 20,
    "adminMaxPct" DECIMAL(7,4) NOT NULL DEFAULT 100,
    "updatedById" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DiscountPolicy_pkey" PRIMARY KEY ("organizationId")
);

-- CreateIndex
CREATE INDEX "GatewayRefund_paymentId_idx" ON "GatewayRefund"("paymentId");

-- CreateIndex
CREATE INDEX "GatewayRefund_organizationId_outletId_status_idx" ON "GatewayRefund"("organizationId", "outletId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "GatewayRefund_organizationId_idempotencyKey_key" ON "GatewayRefund"("organizationId", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "GatewayRefund_organizationId_gatewayKey_key" ON "GatewayRefund"("organizationId", "gatewayKey");

