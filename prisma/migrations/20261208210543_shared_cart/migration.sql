-- Roadmap G-18: a cart several guests at one table fill from their own phones (dishes only)

-- CreateTable
CREATE TABLE "SharedCart" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "organizationId" TEXT NOT NULL,
    "outletId" TEXT NOT NULL,
    "tableId" TEXT,
    "code" TEXT NOT NULL,
    "items" TEXT NOT NULL DEFAULT '[]',
    "version" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "orderId" TEXT,
    "expiresAt" DATETIME NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateIndex
CREATE UNIQUE INDEX "SharedCart_code_key" ON "SharedCart"("code");

-- CreateIndex
CREATE INDEX "SharedCart_organizationId_outletId_idx" ON "SharedCart"("organizationId", "outletId");

-- CreateIndex
CREATE INDEX "SharedCart_expiresAt_idx" ON "SharedCart"("expiresAt");

