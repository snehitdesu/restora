-- Roadmap G-18: a cart several guests at one table fill from their own phones (dishes only)

-- CreateTable
CREATE TABLE "SharedCart" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "outletId" TEXT NOT NULL,
    "tableId" TEXT,
    "code" TEXT NOT NULL,
    "items" TEXT NOT NULL DEFAULT '[]',
    "version" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "orderId" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SharedCart_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SharedCart_code_key" ON "SharedCart"("code");

-- CreateIndex
CREATE INDEX "SharedCart_organizationId_outletId_idx" ON "SharedCart"("organizationId", "outletId");

-- CreateIndex
CREATE INDEX "SharedCart_expiresAt_idx" ON "SharedCart"("expiresAt");

