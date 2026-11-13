/**
 * Bill and receipt templates (V6 increment 8; docs/v6/RECEIPT_TEMPLATE_SPECIFICATION.md).
 *
 *  - One ReceiptTemplate per outlet and format (58 / 80 / A4), pointing at its active version.
 *  - ReceiptTemplateVersion rows are immutable: a save creates version n + 1 (in one transaction with the pointer move,
 *    so two concurrent saves get two distinct version numbers or one is retried).
 *  - Reading for print never fails a print: an unreadable stored config falls back to the default template.
 *  - Permission settings.receipts (Owner / Admin); the route adds step-up re-auth for saving. Another organization's
 *    outlet or template is not found (404).
 */
import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/server/db/client";
import { type AccessContext, NotFoundError, ValidationError, assertOutletAccess } from "@/server/db/scope";
import { assertOutletInOrg } from "@/server/db/outletGuard";
import { assertCan } from "@/server/auth/rbac";
import { writeAudit } from "@/server/audit/log";
import { runInTx, type Tx } from "@/server/services/_workflow";
import { DEFAULT_RECEIPT_TEMPLATE, RECEIPT_FORMATS, parseReceiptTemplate, readStoredTemplate, type ReceiptFormat, type ReceiptTemplateConfig } from "@/domain/receiptTemplate";

type Client = PrismaClient | Tx;

const formatSchema = z.enum(RECEIPT_FORMATS);

/** The receipt format a thermal printer uses (its roll); A4 is only ever chosen explicitly. */
export const formatForPaper = (paperWidthMm: number): ReceiptFormat => (paperWidthMm === 58 ? "58" : "80");

export type TemplateView = { format: ReceiptFormat; version: number | null; versionId: string | null; config: ReceiptTemplateConfig; isDefault: boolean };

/** The active configuration for an outlet and format, for printing (no permission check: printing already checked). */
export async function activeTemplate(db: Client, organizationId: string, outletId: string, format: ReceiptFormat): Promise<{ versionId: string | null; config: ReceiptTemplateConfig }> {
  const t = await db.receiptTemplate.findUnique({ where: { outletId_format: { outletId, format } }, include: { activeVersion: { select: { id: true, config: true } } } });
  if (!t || t.organizationId !== organizationId || !t.activeVersion) return { versionId: null, config: DEFAULT_RECEIPT_TEMPLATE };
  return { versionId: t.activeVersion.id, config: readStoredTemplate(t.activeVersion.config) };
}

/** The active version of every format at an outlet, as stored on an invoice when it is issued (JSON text). */
export async function templateSnapshot(db: Client, organizationId: string, outletId: string): Promise<string> {
  const rows = await db.receiptTemplate.findMany({ where: { organizationId, outletId }, select: { format: true, activeVersionId: true } });
  return JSON.stringify(Object.fromEntries(RECEIPT_FORMATS.map((f) => [f, rows.find((r) => r.format === f)?.activeVersionId ?? null])));
}

/** A specific version (an issued invoice's), for reprinting it exactly as issued; null / missing = the default. */
export async function templateVersionConfig(db: Client, organizationId: string, versionId: string | null | undefined): Promise<ReceiptTemplateConfig> {
  if (!versionId) return DEFAULT_RECEIPT_TEMPLATE;
  const v = await db.receiptTemplateVersion.findUnique({ where: { id: versionId }, select: { organizationId: true, config: true } });
  if (!v || v.organizationId !== organizationId) return DEFAULT_RECEIPT_TEMPLATE;
  return readStoredTemplate(v.config);
}

/** Every format's template at an outlet (the default where none was saved). */
export async function listTemplates(db: PrismaClient, ctx: AccessContext, outletId: string): Promise<TemplateView[]> {
  await assertOutletInOrg(db, ctx, outletId);
  assertOutletAccess(ctx, outletId);
  assertCan(ctx, "settings.receipts", outletId);
  const rows = await db.receiptTemplate.findMany({ where: { organizationId: ctx.organizationId, outletId }, include: { activeVersion: true } });
  return RECEIPT_FORMATS.map((format) => {
    const r = rows.find((x) => x.format === format);
    if (!r?.activeVersion) return { format, version: null, versionId: null, config: DEFAULT_RECEIPT_TEMPLATE, isDefault: true };
    return { format, version: r.activeVersion.version, versionId: r.activeVersion.id, config: readStoredTemplate(r.activeVersion.config), isDefault: false };
  });
}

/** The saved versions of one format at an outlet, newest first. */
export async function listTemplateVersions(db: PrismaClient, ctx: AccessContext, outletId: string, format: unknown) {
  const f = formatSchema.parse(format);
  await assertOutletInOrg(db, ctx, outletId);
  assertOutletAccess(ctx, outletId);
  assertCan(ctx, "settings.receipts", outletId);
  const t = await db.receiptTemplate.findUnique({ where: { outletId_format: { outletId, format: f } } });
  if (!t) return [];
  if (t.organizationId !== ctx.organizationId) throw new NotFoundError("Template not found");
  const rows = await db.receiptTemplateVersion.findMany({ where: { templateId: t.id, organizationId: ctx.organizationId }, orderBy: { version: "desc" }, take: 50 });
  return rows.map((v) => ({ id: v.id, version: v.version, active: v.id === t.activeVersionId, createdAt: v.createdAt, createdById: v.createdById, config: readStoredTemplate(v.config) }));
}

const saveSchema = z.object({ outletId: z.string().min(1), format: formatSchema, config: z.unknown() }).strict();

/** Save a new version and make it active. Returns the new version. */
export async function saveTemplate(ctx: AccessContext, input: z.input<typeof saveSchema>, db: PrismaClient = prisma) {
  const d = saveSchema.parse(input);
  await assertOutletInOrg(db, ctx, d.outletId);
  assertOutletAccess(ctx, d.outletId);
  assertCan(ctx, "settings.receipts", d.outletId);
  let config: ReceiptTemplateConfig;
  try {
    config = parseReceiptTemplate(d.config);
  } catch (e) {
    if (e instanceof z.ZodError) throw new ValidationError("The template is not valid", { fieldErrors: e.flatten().fieldErrors as Record<string, string[]> });
    throw e;
  }
  const json = JSON.stringify(config);
  return runInTx(db, async (tx) => {
    const t =
      (await tx.receiptTemplate.findUnique({ where: { outletId_format: { outletId: d.outletId, format: d.format } } })) ??
      (await tx.receiptTemplate.create({ data: { organizationId: ctx.organizationId, outletId: d.outletId, format: d.format } }));
    if (t.organizationId !== ctx.organizationId) throw new NotFoundError("Template not found");
    const top = await tx.receiptTemplateVersion.aggregate({ where: { templateId: t.id, organizationId: ctx.organizationId }, _max: { version: true } });
    const version = (top._max.version ?? 0) + 1;
    const v = await tx.receiptTemplateVersion.create({ data: { organizationId: ctx.organizationId, templateId: t.id, version, config: json, createdById: ctx.userId === "system" ? null : ctx.userId } });
    await tx.receiptTemplate.updateMany({ where: { id: t.id, organizationId: ctx.organizationId }, data: { activeVersionId: v.id } });
    await writeAudit(tx, ctx, { action: "UPDATE", entityType: "ReceiptTemplate", entityId: t.id, outletId: d.outletId, after: { format: d.format, version, config } });
    return { format: d.format, version, versionId: v.id, config, isDefault: false } satisfies TemplateView;
  });
}
