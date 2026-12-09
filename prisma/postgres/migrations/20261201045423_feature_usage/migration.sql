-- Built-in product analytics: FeatureUsage counts per restaurant per day (owner decision 2026-12-01)

-- CreateTable
CREATE TABLE "FeatureUsage" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "feature" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "FeatureUsage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "FeatureUsage_day_idx" ON "FeatureUsage"("day");

-- CreateIndex
CREATE UNIQUE INDEX "FeatureUsage_organizationId_day_feature_key" ON "FeatureUsage"("organizationId", "day", "feature");

