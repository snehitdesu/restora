-- V6 increment 8 (bill and receipt templates; docs/v6/RECEIPT_TEMPLATE_SPECIFICATION.md): per outlet and format
-- (58 | 80 | A4) an immutable version history and the active version; an issued invoice records the versions in use.
-- Additive: no existing row changes; invoices issued earlier have no snapshot and keep the default layout.

-- AlterTable
ALTER TABLE "TaxInvoice" ADD COLUMN "templateSnapshot" TEXT;

-- CreateTable
CREATE TABLE "ReceiptTemplate" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "organizationId" TEXT NOT NULL,
    "outletId" TEXT NOT NULL,
    "format" TEXT NOT NULL,
    "activeVersionId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "ReceiptTemplate_activeVersionId_fkey" FOREIGN KEY ("activeVersionId") REFERENCES "ReceiptTemplateVersion" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ReceiptTemplateVersion" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "organizationId" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "config" TEXT NOT NULL,
    "createdById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ReceiptTemplateVersion_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "ReceiptTemplate" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "ReceiptTemplate_activeVersionId_key" ON "ReceiptTemplate"("activeVersionId");

-- CreateIndex
CREATE INDEX "ReceiptTemplate_organizationId_idx" ON "ReceiptTemplate"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "ReceiptTemplate_outletId_format_key" ON "ReceiptTemplate"("outletId", "format");

-- CreateIndex
CREATE INDEX "ReceiptTemplateVersion_organizationId_idx" ON "ReceiptTemplateVersion"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "ReceiptTemplateVersion_templateId_version_key" ON "ReceiptTemplateVersion"("templateId", "version");

