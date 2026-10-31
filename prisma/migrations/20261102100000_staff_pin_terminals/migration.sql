-- Shared-terminal staff PIN sign-in (server/auth/staffPin.ts). Additive: three new tables and two nullable /
-- defaulted columns on Session (ALTER ... ADD COLUMN, as 20261004120000_session_security did: no table rebuild, no
-- rows copied). Existing sessions read as PASSWORD sessions with no terminal.

-- AlterTable
ALTER TABLE "Session" ADD COLUMN "authMethod" TEXT NOT NULL DEFAULT 'PASSWORD';
ALTER TABLE "Session" ADD COLUMN "terminalId" TEXT;

-- CreateTable
CREATE TABLE "StaffPin" (
    "userId" TEXT NOT NULL PRIMARY KEY,
    "organizationId" TEXT NOT NULL,
    "pinHash" TEXT NOT NULL,
    "failedAttempts" INTEGER NOT NULL DEFAULT 0,
    "lockedUntil" DATETIME,
    "disabledAt" DATETIME,
    "setById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "StaffPin_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Terminal" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "organizationId" TEXT NOT NULL,
    "outletId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "enrolledById" TEXT NOT NULL,
    "lastSeenAt" DATETIME,
    "revokedAt" DATETIME,
    "revokedById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Terminal_outletId_fkey" FOREIGN KEY ("outletId") REFERENCES "Outlet" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "PinApproval" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "organizationId" TEXT NOT NULL,
    "outletId" TEXT NOT NULL,
    "terminalId" TEXT NOT NULL,
    "approverId" TEXT NOT NULL,
    "requesterId" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" DATETIME NOT NULL,
    "usedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateIndex
CREATE INDEX "Session_terminalId_idx" ON "Session"("terminalId");

-- CreateIndex
CREATE INDEX "StaffPin_organizationId_idx" ON "StaffPin"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "Terminal_tokenHash_key" ON "Terminal"("tokenHash");

-- CreateIndex
CREATE INDEX "Terminal_organizationId_outletId_idx" ON "Terminal"("organizationId", "outletId");

-- CreateIndex
CREATE UNIQUE INDEX "PinApproval_tokenHash_key" ON "PinApproval"("tokenHash");

-- CreateIndex
CREATE INDEX "PinApproval_targetId_scope_idx" ON "PinApproval"("targetId", "scope");

-- CreateIndex
CREATE INDEX "PinApproval_expiresAt_idx" ON "PinApproval"("expiresAt");
