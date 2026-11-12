-- Password recovery: cancelled / superseded password links are told apart from used ones (PasswordToken.revokedAt,
-- revokedById), and support-authorized Owner recovery requests (OwnerRecoveryRequest).
-- Additive: two nullable columns and one new table. Existing rows are untouched.

-- AlterTable
ALTER TABLE "PasswordToken" ADD COLUMN "revokedAt" DATETIME;
ALTER TABLE "PasswordToken" ADD COLUMN "revokedById" TEXT;

-- CreateTable
CREATE TABLE "OwnerRecoveryRequest" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "organizationId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "nonce" TEXT NOT NULL,
    "expiresAt" DATETIME NOT NULL,
    "usedAt" DATETIME,
    "failedAttempts" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "OwnerRecoveryRequest_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "OwnerRecoveryRequest_nonce_key" ON "OwnerRecoveryRequest"("nonce");

-- CreateIndex
CREATE INDEX "OwnerRecoveryRequest_userId_usedAt_idx" ON "OwnerRecoveryRequest"("userId", "usedAt");
