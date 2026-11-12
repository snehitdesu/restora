-- Password recovery: cancelled / superseded password links are told apart from used ones (PasswordToken.revokedAt,
-- revokedById), and support-authorized Owner recovery requests (OwnerRecoveryRequest).
-- Additive: two nullable columns and one new table. Existing rows are untouched.

-- AlterTable
ALTER TABLE "PasswordToken" ADD COLUMN     "revokedAt" TIMESTAMP(3),
ADD COLUMN     "revokedById" TEXT;

-- CreateTable
CREATE TABLE "OwnerRecoveryRequest" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "nonce" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "failedAttempts" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OwnerRecoveryRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "OwnerRecoveryRequest_nonce_key" ON "OwnerRecoveryRequest"("nonce");

-- CreateIndex
CREATE INDEX "OwnerRecoveryRequest_userId_usedAt_idx" ON "OwnerRecoveryRequest"("userId", "usedAt");

-- AddForeignKey
ALTER TABLE "OwnerRecoveryRequest" ADD CONSTRAINT "OwnerRecoveryRequest_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
