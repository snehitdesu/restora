-- Restaurant-owner sign-up from the website (/signup): a pending request until the owner opens the emailed link.
-- Additive: one new table and its indexes; no existing table or row changes. No password and no raw token is stored.

-- CreateTable
CREATE TABLE "OwnerSignup" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "organizationName" TEXT NOT NULL,
    "outletName" TEXT NOT NULL,
    "ownerName" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "usedAt" TIMESTAMP(3),

    CONSTRAINT "OwnerSignup_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "OwnerSignup_tokenHash_key" ON "OwnerSignup"("tokenHash");

-- CreateIndex
CREATE INDEX "OwnerSignup_email_idx" ON "OwnerSignup"("email");

-- CreateIndex
CREATE INDEX "OwnerSignup_expiresAt_idx" ON "OwnerSignup"("expiresAt");
