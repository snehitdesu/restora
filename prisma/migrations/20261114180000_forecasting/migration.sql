-- V6 increment 10 (forecasting; docs/v6/FORECASTING_SPECIFICATION.md): manager overrides with reasons, and recorded
-- forecasts whose accuracy (MAPE / WAPE) is measured after the horizon. Additive; no existing row changes.

-- CreateTable
CREATE TABLE "ForecastOverride" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "organizationId" TEXT NOT NULL,
    "outletId" TEXT NOT NULL,
    "materialId" TEXT NOT NULL,
    "startDate" TEXT NOT NULL,
    "horizon" INTEGER NOT NULL,
    "total" REAL NOT NULL,
    "modelTotal" REAL,
    "reason" TEXT NOT NULL,
    "createdById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "ForecastSnapshot" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "organizationId" TEXT NOT NULL,
    "outletId" TEXT NOT NULL,
    "materialId" TEXT NOT NULL,
    "startDate" TEXT NOT NULL,
    "horizon" INTEGER NOT NULL,
    "days" TEXT NOT NULL,
    "modelVersion" TEXT NOT NULL,
    "createdById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "mape" REAL,
    "wape" REAL,
    "evaluatedAt" DATETIME
);

-- CreateIndex
CREATE INDEX "ForecastOverride_organizationId_outletId_materialId_startDate_idx" ON "ForecastOverride"("organizationId", "outletId", "materialId", "startDate");

-- CreateIndex
CREATE INDEX "ForecastSnapshot_organizationId_outletId_evaluatedAt_idx" ON "ForecastSnapshot"("organizationId", "outletId", "evaluatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "ForecastSnapshot_outletId_materialId_startDate_horizon_key" ON "ForecastSnapshot"("outletId", "materialId", "startDate", "horizon");

