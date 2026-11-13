-- Business-day calendar (V6 increment 1, docs/v6/BUSINESS_DAY_SPECIFICATION.md): OutletDayRule holds effective-dated
-- rules "from business date X on, a day starts at HH:MM in time zone Z". One calendar per outlet, used by order tokens,
-- day close and locks, finance, reports and analytics alike.
-- Additive: one new table, no rows. With no rows an outlet keeps the pre-V6 calendar (local midnight in
-- Outlet.timezone), so every existing business day, day close and report is unchanged by this migration. Rollback:
-- the previous release ignores the table.

-- CreateTable
CREATE TABLE "OutletDayRule" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "outletId" TEXT NOT NULL,
    "effectiveFrom" TEXT NOT NULL,
    "startsAt" TEXT NOT NULL,
    "timezone" TEXT NOT NULL,
    "reason" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OutletDayRule_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "OutletDayRule_organizationId_outletId_idx" ON "OutletDayRule"("organizationId", "outletId");

-- CreateIndex
CREATE UNIQUE INDEX "OutletDayRule_outletId_effectiveFrom_key" ON "OutletDayRule"("outletId", "effectiveFrom");

-- AddForeignKey
ALTER TABLE "OutletDayRule" ADD CONSTRAINT "OutletDayRule_outletId_fkey" FOREIGN KEY ("outletId") REFERENCES "Outlet"("id") ON DELETE CASCADE ON UPDATE CASCADE;
