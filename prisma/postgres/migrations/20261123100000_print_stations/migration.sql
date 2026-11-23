-- Print stations (Option A, cloud-hosted restaurants): one credential per counter PC, shown once and stored as a hash.
-- Additive: one new table and its indexes; no existing table or row changes.

-- CreateTable
CREATE TABLE "PrintStation" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "outletId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "PrintStation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PrintStation_tokenHash_key" ON "PrintStation"("tokenHash");

-- CreateIndex
CREATE INDEX "PrintStation_organizationId_outletId_idx" ON "PrintStation"("organizationId", "outletId");

-- CreateIndex
CREATE UNIQUE INDEX "PrintStation_outletId_name_key" ON "PrintStation"("outletId", "name");
