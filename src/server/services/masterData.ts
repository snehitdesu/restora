/**
 * Master-data administration: units (+ conversions), material categories,
 * materials, vendors (+ vendor-material links), outlets, floors and tables.
 *
 * Authority (Stage A scope model, rbac.ts PERMISSION_SCOPE):
 *  - The shared catalogue (units, categories, materials, vendors, vendor links) needs master.manage / vendor.manage in
 *    catalogue scope: an organization-wide role, or the permission held at EVERY active outlet. A one-outlet
 *    restaurant's Manager qualifies; a manager of one outlet among several does not change data the others use.
 *  - Vendor activation and payment identity (bank account, IFSC, UPI, GSTIN) need vendor.approve (organization
 *    administration): the classic fraud path is changing a payee and then paying it.
 *  - Outlets: create needs org.manage; contact details can be edited by the
 *    outlet's own manager (outlet.manage there); code / timezone / currency / active / GSTIN / invoice series need
 *    outlet.structure (organization administration; timezone moves business-day boundaries).
 *  - Floors and tables: outlet.manage at that outlet. Table status: outlet.manage
 *    or order.modify there (front-of-house marks tables clean/available).
 *
 * Invariants protected: a unit's code/kind cannot change once used; a unit
 * used as a base unit cannot be deactivated; a material's base unit cannot
 * change once stock has moved; SKU / codes stay unique. Every mutation audits.
 */
import { TOKEN_PREFIX_RE } from "@/domain/token";
import { closeStaleTicketsTx } from "@/server/services/kitchenDisplay";
import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import { patchOf } from "@/server/zodPatch";
import { defaultSeries, gstinSchema } from "@/domain/gst";
import { assertNotCounterSeries } from "@/server/services/printStations";
import { UnitKind, TableStatus, VendorStatus, VENDOR_STATUS_TRANSITIONS } from "@/constants/enums";
import { prisma } from "@/server/db/client";
import { type AccessContext, assertOutletAccess, ForbiddenError, NotFoundError, ValidationError } from "@/server/db/scope";
import { assertCan, can, type Permission } from "@/server/auth/rbac";
import { writeAudit } from "@/server/audit/log";
import { issueOutletQrToken, issueTableQrToken } from "@/server/qr/tableToken";
import { type Client, type Tx, runInTx, assertTransition } from "@/server/services/_workflow";
import { CALENDAR_ORIGIN, DEFAULT_DAY_START, isValidTimeZone } from "@/domain/time";
import { calendarSummary, loadDayCalendars, outletDayCalendar, scheduleDayRuleTx } from "@/server/services/businessDay";
import { D, money, qty as roundQty, type Decimalish } from "@/domain/money";
import { textContains } from "@/server/db/search";
import { TABLE_SHAPES, planProblems, type PlanRect } from "@/domain/floorPlan";

/** The shared catalogue: master.manage / vendor.manage in catalogue scope (see the header). */
export function assertCatalogue(ctx: AccessContext, permission: Extract<Permission, "master.manage" | "vendor.manage">) {
  assertCan(ctx, permission);
}

/** Supplier fields that identify who gets paid: changed only with vendor.approve. */
const VENDOR_PAYMENT_FIELDS = ["bankAccount", "bankIfsc", "upiId", "gstin"] as const;

async function unique<T>(fn: () => Promise<T>, message: string): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if ((e as { code?: string })?.code === "P2002") throw new ValidationError(message);
    throw e;
  }
}

function page<T extends { id: string }>(rows: T[], take: number) {
  const items = rows.slice(0, take);
  return { items, nextCursor: rows.length > take ? items[items.length - 1].id : null };
}

const pageQuery = z.object({ take: z.coerce.number().int().positive().max(200).default(50), cursor: z.string().optional() });

async function loadOrg<T extends { organizationId: string }>(row: T | null, ctx: AccessContext, what: string): Promise<T> {
  if (!row || row.organizationId !== ctx.organizationId) throw new NotFoundError(`${what} not found`);
  return row;
}

// ============================================================
// Units + conversions
// ============================================================

const unitSchema = z.object({ code: z.string().trim().min(1).max(12), name: z.string().trim().min(1).max(40), kind: UnitKind.zod });

export async function createUnit(ctx: AccessContext, input: z.input<typeof unitSchema>, db: Client = prisma) {
  const data = unitSchema.parse(input);
  assertCatalogue(ctx, "master.manage");
  return runInTx(db, async (tx) => {
    const unit = await unique(() => tx.unit.create({ data: { organizationId: ctx.organizationId, ...data } }), `Unit code "${data.code}" already exists`);
    await writeAudit(tx, ctx, { action: "CREATE", entityType: "Unit", entityId: unit.id, after: data });
    return unit;
  });
}

async function unitInUse(tx: Tx, organizationId: string, unitId: string) {
  const [materials, ledger, conversions] = await Promise.all([
    tx.material.count({ where: { organizationId, baseUnitId: unitId } }),
    tx.inventoryLedger.count({ where: { organizationId, unitId } }),
    tx.unitConversion.count({ where: { organizationId, OR: [{ fromUnitId: unitId }, { toUnitId: unitId }] } }),
  ]);
  return materials + ledger + conversions > 0;
}

export async function updateUnit(ctx: AccessContext, unitId: string, patch: { code?: string; name?: string; kind?: string; active?: boolean }, db: Client = prisma) {
  const data = patchOf(unitSchema).extend({ active: z.boolean().optional() }).parse(patch);
  assertCatalogue(ctx, "master.manage");
  return runInTx(db, async (tx) => {
    const unit = await loadOrg(await tx.unit.findFirst({ where: { id: unitId, organizationId: ctx.organizationId } }), ctx, "Unit");
    const structural = (data.code !== undefined && data.code !== unit.code) || (data.kind !== undefined && data.kind !== unit.kind);
    if (structural && (await unitInUse(tx, ctx.organizationId, unitId))) throw new ValidationError("A unit in use cannot change its code or kind (it would corrupt quantities)");
    if (data.active === false && (await tx.material.count({ where: { organizationId: ctx.organizationId, baseUnitId: unitId, active: true } }))) throw new ValidationError("Unit is the base unit of active materials");
    const updated = await unique(() => tx.unit.update({ where: { id: unitId, organizationId: ctx.organizationId }, data }), `Unit code "${data.code}" already exists`);
    await writeAudit(tx, ctx, { action: "UPDATE", entityType: "Unit", entityId: unitId, before: { code: unit.code, name: unit.name, kind: unit.kind, active: unit.active }, after: data });
    return updated;
  });
}

export function listUnits(db: PrismaClient, ctx: AccessContext) {
  assertCan(ctx, "master.view");
  return db.unit.findMany({ where: { organizationId: ctx.organizationId }, orderBy: [{ kind: "asc" }, { code: "asc" }], take: 500 });
}

const conversionSchema = z.object({ fromUnitId: z.string(), toUnitId: z.string(), factor: z.number().positive().max(1_000_000), materialId: z.string().optional() });

/** 1 fromUnit = factor × toUnit. Global conversions must stay within one unit kind. */
export async function createUnitConversion(ctx: AccessContext, input: z.input<typeof conversionSchema>, db: Client = prisma) {
  const data = conversionSchema.parse(input);
  assertCatalogue(ctx, "master.manage");
  if (data.fromUnitId === data.toUnitId) throw new ValidationError("Conversion needs two different units");
  return runInTx(db, async (tx) => {
    const [from, to] = await Promise.all([tx.unit.findFirst({ where: { id: data.fromUnitId, organizationId: ctx.organizationId } }), tx.unit.findFirst({ where: { id: data.toUnitId, organizationId: ctx.organizationId } })]);
    await loadOrg(from, ctx, "Unit");
    await loadOrg(to, ctx, "Unit");
    if (data.materialId) await loadOrg(await tx.material.findFirst({ where: { id: data.materialId, organizationId: ctx.organizationId } }), ctx, "Material");
    else if (from!.kind !== to!.kind) throw new ValidationError("A global conversion must be between units of the same kind; use a material-specific conversion");
    const conv = await unique(
      () => tx.unitConversion.create({ data: { organizationId: ctx.organizationId, fromUnitId: data.fromUnitId, toUnitId: data.toUnitId, factor: D(data.factor), materialId: data.materialId ?? null } }),
      "This conversion already exists"
    );
    await writeAudit(tx, ctx, { action: "CREATE", entityType: "UnitConversion", entityId: conv.id, after: data });
    return conv;
  });
}

// ============================================================
// Material categories + materials
// ============================================================

export async function createMaterialCategory(ctx: AccessContext, input: { name: string; parentId?: string }, db: Client = prisma) {
  const data = z.object({ name: z.string().trim().min(1).max(80), parentId: z.string().optional() }).parse(input);
  assertCatalogue(ctx, "master.manage");
  return runInTx(db, async (tx) => {
    if (data.parentId) await loadOrg(await tx.materialCategory.findFirst({ where: { id: data.parentId, organizationId: ctx.organizationId } }), ctx, "Parent category");
    const cat = await unique(() => tx.materialCategory.create({ data: { organizationId: ctx.organizationId, ...data } }), `Category "${data.name}" already exists`);
    await writeAudit(tx, ctx, { action: "CREATE", entityType: "MaterialCategory", entityId: cat.id, after: data });
    return cat;
  });
}

export const materialInputSchema = z.object({
  sku: z.string().trim().min(1).max(40),
  name: z.string().trim().min(1).max(120),
  /** The maker's brand ("Amul"); null clears it. */
  brand: z.string().trim().min(1).max(60).nullable().optional(),
  baseUnitId: z.string(),
  purchaseUnitId: z.string().optional(),
  categoryId: z.string().optional(),
  taxPct: z.number().min(0).max(28).default(0),
  minStock: z.number().nonnegative().default(0),
  reorderLevel: z.number().nonnegative().default(0),
  /** Order-up-to level for the reorder engine; null = the reorder level is the par. */
  parLevel: z.number().nonnegative().nullable().optional(),
  preferredVendorId: z.string().optional(),
  perishable: z.boolean().default(false),
  trackBatch: z.boolean().default(false),
});

/** A par (order-up-to) level below the reorder point would never be ordered up to. */
function assertParLevel(reorderLevel: Decimalish, parLevel: Decimalish | null | undefined) {
  if (parLevel != null && D(parLevel).lt(D(reorderLevel))) throw new ValidationError("The par level (order up to) cannot be below the reorder level");
}

async function assertMaterialRefs(tx: Tx, ctx: AccessContext, d: { baseUnitId?: string; purchaseUnitId?: string; categoryId?: string; preferredVendorId?: string }) {
  if (d.baseUnitId) {
    const u = await loadOrg(await tx.unit.findFirst({ where: { id: d.baseUnitId, organizationId: ctx.organizationId } }), ctx, "Base unit");
    if (!u.active) throw new ValidationError("Base unit is inactive");
  }
  if (d.purchaseUnitId) await loadOrg(await tx.unit.findFirst({ where: { id: d.purchaseUnitId, organizationId: ctx.organizationId } }), ctx, "Purchase unit");
  if (d.categoryId) await loadOrg(await tx.materialCategory.findFirst({ where: { id: d.categoryId, organizationId: ctx.organizationId } }), ctx, "Category");
  if (d.preferredVendorId) await loadOrg(await tx.vendor.findFirst({ where: { id: d.preferredVendorId, organizationId: ctx.organizationId } }), ctx, "Vendor");
}

export async function createMaterial(ctx: AccessContext, input: z.input<typeof materialInputSchema>, db: Client = prisma) {
  const data = materialInputSchema.parse(input);
  assertCatalogue(ctx, "master.manage");
  assertParLevel(data.reorderLevel, data.parLevel);
  return runInTx(db, async (tx) => {
    await assertMaterialRefs(tx, ctx, data);
    const m = await unique(
      () => tx.material.create({ data: { organizationId: ctx.organizationId, ...data, taxPct: D(data.taxPct), minStock: D(data.minStock), reorderLevel: D(data.reorderLevel), parLevel: data.parLevel == null ? null : D(data.parLevel), createdById: ctx.userId === "system" ? null : ctx.userId } }),
      `SKU "${data.sku}" already exists`
    );
    await writeAudit(tx, ctx, { action: "CREATE", entityType: "Material", entityId: m.id, after: { sku: data.sku, name: data.name, baseUnitId: data.baseUnitId, brand: data.brand ?? null } });
    return m;
  });
}

export async function updateMaterial(ctx: AccessContext, materialId: string, patch: Partial<z.input<typeof materialInputSchema>> & { active?: boolean }, db: Client = prisma) {
  const data = patchOf(materialInputSchema).extend({ active: z.boolean().optional() }).parse(patch);
  assertCatalogue(ctx, "master.manage");
  return runInTx(db, async (tx) => {
    const m = await loadOrg(await tx.material.findFirst({ where: { id: materialId, organizationId: ctx.organizationId } }), ctx, "Material");
    if (data.baseUnitId && data.baseUnitId !== m.baseUnitId && (await tx.inventoryLedger.count({ where: { organizationId: ctx.organizationId, materialId } }))) {
      throw new ValidationError("Base unit cannot change after stock has moved (ledger quantities are in the base unit)");
    }
    await assertMaterialRefs(tx, ctx, data);
    assertParLevel(data.reorderLevel ?? m.reorderLevel, data.parLevel !== undefined ? data.parLevel : m.parLevel);
    const updated = await unique(
      () => tx.material.update({ where: { id: materialId, organizationId: ctx.organizationId }, data: { ...data, ...(data.taxPct !== undefined ? { taxPct: D(data.taxPct) } : {}), ...(data.minStock !== undefined ? { minStock: D(data.minStock) } : {}), ...(data.reorderLevel !== undefined ? { reorderLevel: D(data.reorderLevel) } : {}), ...(data.parLevel !== undefined ? { parLevel: data.parLevel === null ? null : D(data.parLevel) } : {}) } }),
      `SKU "${data.sku}" already exists`
    );
    await writeAudit(tx, ctx, { action: "UPDATE", entityType: "Material", entityId: materialId, before: { sku: m.sku, name: m.name, active: m.active, baseUnitId: m.baseUnitId, brand: m.brand }, after: data });
    return updated;
  });
}

export async function listMaterials(db: PrismaClient, ctx: AccessContext, query: { search?: string; categoryId?: string; active?: boolean; take?: number; cursor?: string } = {}) {
  assertCan(ctx, "master.view");
  const q = pageQuery.extend({ search: z.string().max(100).optional(), categoryId: z.string().optional(), active: z.boolean().optional() }).parse(query);
  const rows = await db.material.findMany({
    where: {
      organizationId: ctx.organizationId,
      ...(q.categoryId ? { categoryId: q.categoryId } : {}),
      ...(q.active !== undefined ? { active: q.active } : {}),
      ...(q.search ? { OR: [{ name: textContains(q.search) }, { sku: textContains(q.search) }, { brand: textContains(q.search) }] } : {}),
    },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    take: q.take + 1,
    include: { baseUnit: { select: { code: true } }, category: { select: { name: true } } },
    ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
  });
  return page(rows, q.take);
}

export async function getMaterial(db: PrismaClient, ctx: AccessContext, materialId: string) {
  assertCan(ctx, "master.view");
  const m = await loadOrg(await db.material.findFirst({ where: { id: materialId, organizationId: ctx.organizationId }, include: { baseUnit: true, category: true, vendorLinks: true } }), ctx, "Material");
  // Lets the UI lock the base unit once it can no longer change (updateMaterial enforces it).
  const stockMoved = (await db.inventoryLedger.count({ where: { materialId, organizationId: ctx.organizationId }, take: 1 })) > 0;
  return { ...m, stockMoved };
}

// ============================================================
// Vendors + vendor-material links
// ============================================================

export const vendorInputSchema = z.object({
  name: z.string().trim().min(1).max(120),
  companyName: z.string().max(160).optional(),
  phone: z.string().max(20).optional(),
  email: z.string().email().optional(),
  address: z.string().max(500).optional(),
  gstin: gstinSchema.optional(),
  bankAccount: z.string().regex(/^[0-9]{6,20}$/, "Bank account must be 6-20 digits").optional(),
  bankIfsc: z.string().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, "Invalid IFSC").optional(),
  paymentTerms: z.string().max(20).optional(),
  /** What kind of vendor (Dairy, Produce, Packaging ...) and the GST nature of supply. */
  category: z.string().trim().min(1).max(60).nullable().optional(),
  natureOfSupply: z.enum(["GOODS", "SERVICES", "BOTH"]).nullable().optional(),
  creditLimit: z.number().nonnegative().default(0),
  upiId: z.string().trim().regex(/^[\w.-]{2,256}@[a-zA-Z][a-zA-Z0-9]{1,63}$/, "Invalid UPI id (name@bank)").optional(),
  notes: z.string().max(1000).optional(),
});

/** What a restricted reader sees for a payment detail that is on file (no digits of it). */
export const VENDOR_DETAIL_ON_FILE = "••••";

/**
 * Supplier bank account, IFSC and UPI id are the Owner's (vendor.approve, Stage A5): every vendor this service returns
 * passes through here, so a Manager editing a phone number or deactivating a supplier never receives them. A restricted
 * reader learns only whether a detail is on file, and `paymentDetailsRestricted` tells the screen to explain why.
 */
export function maskVendor<T extends { bankAccount: string | null; bankIfsc: string | null; upiId?: string | null }>(ctx: AccessContext, v: T): T & { paymentDetailsRestricted: boolean } {
  if (can(ctx, "vendor.approve")) return { ...v, paymentDetailsRestricted: false };
  const onFile = (x: string | null | undefined) => (x ? VENDOR_DETAIL_ON_FILE : null);
  return { ...v, bankAccount: onFile(v.bankAccount), bankIfsc: onFile(v.bankIfsc), ...(v.upiId !== undefined ? { upiId: onFile(v.upiId) } : {}), paymentDetailsRestricted: true };
}

/**
 * New vendors start PENDING (proposal module 01: "must be approved before
 * anyone can buy from them"); approval is setVendorStatus(ACTIVE).
 */
export async function createVendor(ctx: AccessContext, input: z.input<typeof vendorInputSchema>, db: Client = prisma) {
  const data = vendorInputSchema.parse(input);
  assertCatalogue(ctx, "vendor.manage");
  // Bank / IFSC / UPI are set by an approver. GSTIN may be recorded at creation: the vendor stays PENDING until an
  // approver activates it, and changing it later needs vendor.approve (updateVendor).
  if (data.bankAccount !== undefined || data.bankIfsc !== undefined || data.upiId !== undefined) assertCan(ctx, "vendor.approve");
  return runInTx(db, async (tx) => {
    const v = await unique(() => tx.vendor.create({ data: { organizationId: ctx.organizationId, ...data, creditLimit: money(data.creditLimit), status: "PENDING", active: false, createdById: ctx.userId === "system" ? null : ctx.userId } }), `Vendor "${data.name}" already exists`);
    await writeAudit(tx, ctx, { action: "CREATE", entityType: "Vendor", entityId: v.id, after: { name: data.name, gstin: data.gstin, category: data.category ?? null, natureOfSupply: data.natureOfSupply ?? null, status: "PENDING" } });
    return maskVendor(ctx, v);
  });
}

const statusSchema = z.object({ status: VendorStatus.zod, reason: z.string().trim().max(300).optional() });

/**
 * Move a vendor through VENDOR_STATUS_TRANSITIONS. Activating (-> ACTIVE, whether a
 * new or an inactive vendor) and lifting a blacklist need vendor.approve: that is the
 * gate before anyone can buy from, or pay, a vendor. Deactivating and blacklisting
 * need vendor.manage (catalogue scope) and are safe in that direction. Blacklisting
 * needs a reason. Paying dues to an inactive or blacklisted vendor stays possible.
 */
export async function setVendorStatus(ctx: AccessContext, vendorId: string, input: z.input<typeof statusSchema>, db: Client = prisma) {
  const data = statusSchema.parse(input);
  assertCatalogue(ctx, "vendor.manage");
  if (data.status === "ACTIVE") assertCan(ctx, "vendor.approve");
  if (data.status === "BLACKLISTED" && (data.reason ?? "").length < 3) throw new ValidationError("Give a reason for blacklisting the vendor");
  return runInTx(db, async (tx) => {
    const v = await loadOrg(await tx.vendor.findFirst({ where: { id: vendorId, organizationId: ctx.organizationId } }), ctx, "Vendor");
    const from: VendorStatus = VendorStatus.is(v.status) ? v.status : "ACTIVE";
    if (from === data.status) return maskVendor(ctx, v);
    if (from === "BLACKLISTED") assertCan(ctx, "vendor.approve"); // lifting a blacklist
    assertTransition(VENDOR_STATUS_TRANSITIONS, from, data.status, "vendor status");
    const approving = data.status === "ACTIVE";
    const updated = await tx.vendor.update({
      where: { id: vendorId, organizationId: ctx.organizationId },
      data: { status: data.status, active: approving, statusReason: data.reason ?? null, ...(approving ? { approvedById: ctx.userId === "system" ? null : ctx.userId, approvedAt: new Date() } : {}) },
    });
    await writeAudit(tx, ctx, { action: approving ? "APPROVE" : "UPDATE", entityType: "Vendor", entityId: vendorId, before: { status: from }, after: { status: data.status, reason: data.reason } });
    return maskVendor(ctx, updated);
  });
}

export async function updateVendor(ctx: AccessContext, vendorId: string, patch: Partial<z.input<typeof vendorInputSchema>> & { active?: boolean }, db: Client = prisma) {
  // A form that shows the masked placeholder sends it back unchanged: that is "no change", never a new value.
  const unmasked = Object.fromEntries(Object.entries(patch ?? {}).filter(([k, v]) => !((VENDOR_PAYMENT_FIELDS as readonly string[]).includes(k) && v === VENDOR_DETAIL_ON_FILE)));
  const { active, ...data } = patchOf(vendorInputSchema).extend({ active: z.boolean().optional() }).parse(unmasked);
  assertCatalogue(ctx, "vendor.manage");
  if (VENDOR_PAYMENT_FIELDS.some((f) => data[f] !== undefined)) {
    // Compare with the stored values so re-sending an unchanged form never needs an approver.
    const current = await loadOrg(await db.vendor.findFirst({ where: { id: vendorId, organizationId: ctx.organizationId } }), ctx, "Vendor");
    if (VENDOR_PAYMENT_FIELDS.some((f) => data[f] !== undefined && data[f] !== current[f])) assertCan(ctx, "vendor.approve");
  }
  // The old activate / deactivate switch goes through the approval lifecycle.
  if (active !== undefined) {
    const current = await loadOrg(await db.vendor.findFirst({ where: { id: vendorId, organizationId: ctx.organizationId } }), ctx, "Vendor");
    if (active && current.status !== "ACTIVE" && current.status !== "INACTIVE") throw new ValidationError(`Vendor is ${current.status}: approve it instead`);
    await setVendorStatus(ctx, vendorId, { status: active ? "ACTIVE" : "INACTIVE" }, db);
  }
  return runInTx(db, async (tx) => {
    const v = await loadOrg(await tx.vendor.findFirst({ where: { id: vendorId, organizationId: ctx.organizationId } }), ctx, "Vendor");
    if (!Object.keys(data).length) return maskVendor(ctx, v);
    const updated = await unique(() => tx.vendor.update({ where: { id: vendorId, organizationId: ctx.organizationId }, data: { ...data, ...(data.creditLimit !== undefined ? { creditLimit: money(data.creditLimit) } : {}) } }), `Vendor "${data.name}" already exists`);
    // Bank / UPI changes are a classic fraud vector: audit them without storing the details.
    const bankChanged = data.bankAccount !== undefined && data.bankAccount !== v.bankAccount;
    const upiChanged = data.upiId !== undefined && data.upiId !== v.upiId;
    const ifscChanged = data.bankIfsc !== undefined && data.bankIfsc !== v.bankIfsc;
    const gstinChanged = data.gstin !== undefined && data.gstin !== v.gstin;
    // Payment details are recorded as "changed" (account: last 4 digits) with who and when, never in full.
    await writeAudit(tx, ctx, { action: "UPDATE", entityType: "Vendor", entityId: vendorId, before: { name: v.name, status: v.status, category: v.category, natureOfSupply: v.natureOfSupply, gstin: gstinChanged ? v.gstin : undefined }, after: { ...data, bankAccount: bankChanged ? `changed to ••••${data.bankAccount!.slice(-4)}` : undefined, bankIfsc: ifscChanged ? "changed" : undefined, upiId: upiChanged ? "changed" : undefined, gstin: gstinChanged ? data.gstin : undefined, paymentDetailsChanged: bankChanged || ifscChanged || upiChanged || gstinChanged || undefined } });
    return maskVendor(ctx, updated);
  });
}

/** A supplier rule quantity in the material's order unit: positive, at most 4 dp; null clears the rule. */
const ruleQty = z.number().positive().max(1_000_000_000).refine((v) => Math.abs(Math.round(v * 10_000) - v * 10_000) < 1e-6, "Quantities can have at most 4 decimal places").nullable().optional();
const linkSchema = z.object({ vendorId: z.string(), materialId: z.string(), lastRate: z.number().nonnegative().optional(), leadTimeDays: z.number().int().min(0).max(365).optional(), preferred: z.boolean().optional(), minOrderQty: ruleQty, orderMultiple: ruleQty });

/** Upsert a vendor-material link; `preferred` makes this the single preferred vendor for the material. */
export async function linkVendorMaterial(ctx: AccessContext, input: z.input<typeof linkSchema>, db: Client = prisma) {
  const data = linkSchema.parse(input);
  assertCatalogue(ctx, "vendor.manage");
  return runInTx(db, async (tx) => {
    const vendor = await loadOrg(await tx.vendor.findFirst({ where: { id: data.vendorId, organizationId: ctx.organizationId } }), ctx, "Vendor");
    await loadOrg(await tx.material.findFirst({ where: { id: data.materialId, organizationId: ctx.organizationId } }), ctx, "Material");
    // Materials can be linked while a new vendor awaits approval, not to a dropped one.
    if (vendor.status === "INACTIVE" || vendor.status === "BLACKLISTED") throw new ValidationError(`Vendor is ${vendor.status.toLowerCase()}`);
    if (data.preferred) {
      await tx.vendorMaterial.updateMany({ where: { organizationId: ctx.organizationId, materialId: data.materialId, preferred: true }, data: { preferred: false } });
      await tx.material.update({ where: { id: data.materialId, organizationId: ctx.organizationId }, data: { preferredVendorId: data.vendorId } });
    }
    const rule = (v: number | null) => (v === null ? null : roundQty(v));
    const fields = {
      ...(data.lastRate !== undefined ? { lastRate: money(data.lastRate) } : {}), ...(data.leadTimeDays !== undefined ? { leadTimeDays: data.leadTimeDays } : {}), ...(data.preferred !== undefined ? { preferred: data.preferred } : {}),
      ...(data.minOrderQty !== undefined ? { minOrderQty: rule(data.minOrderQty) } : {}), ...(data.orderMultiple !== undefined ? { orderMultiple: rule(data.orderMultiple) } : {}),
    };
    const link = await tx.vendorMaterial.upsert({
      where: { vendorId_materialId: { vendorId: data.vendorId, materialId: data.materialId } },
      create: { organizationId: ctx.organizationId, vendorId: data.vendorId, materialId: data.materialId, ...fields },
      update: fields,
    });
    await writeAudit(tx, ctx, { action: "UPDATE", entityType: "VendorMaterial", entityId: link.id, after: data });
    return link;
  });
}

export async function listVendors(db: PrismaClient, ctx: AccessContext, query: { search?: string; active?: boolean; status?: string; take?: number; cursor?: string } = {}) {
  assertCan(ctx, "vendor.view");
  const q = pageQuery.extend({ search: z.string().max(100).optional(), active: z.boolean().optional(), status: VendorStatus.zod.optional() }).parse(query);
  const rows = await db.vendor.findMany({
    where: { organizationId: ctx.organizationId, ...(q.active !== undefined ? { active: q.active } : {}), ...(q.status ? { status: q.status } : {}), ...(q.search ? { OR: [{ name: textContains(q.search) }, { phone: textContains(q.search) }, { gstin: textContains(q.search) }, { category: textContains(q.search) }] } : {}) },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    take: q.take + 1,
    ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
  });
  const p = page(rows, q.take);
  return { ...p, items: p.items.map((v) => maskVendor(ctx, v)) };
}

export async function getVendor(db: PrismaClient, ctx: AccessContext, vendorId: string) {
  assertCan(ctx, "vendor.view");
  const v = await loadOrg(await db.vendor.findFirst({ where: { id: vendorId, organizationId: ctx.organizationId }, include: { materials: { include: { material: { select: { sku: true, name: true } } } }, contacts: { orderBy: [{ isPrimary: "desc" }, { name: "asc" }, { id: "asc" }] } } }), ctx, "Vendor");
  return maskVendor(ctx, v);
}

// ============================================================
// Outlets
// ============================================================

const tz = z.string().refine(isValidTimeZone, "Unknown IANA timezone");
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Time must be HH:MM");
/** A UPI payee address: name@handle (NPCI VPA format). */
export const UPI_VPA_RE = /^[A-Za-z0-9._-]{2,256}@[A-Za-z][A-Za-z0-9]{1,63}$/;

const outletSchema = z.object({
  code: z.string().trim().min(1).max(20),
  name: z.string().trim().min(1).max(120),
  address: z.string().max(500).optional(),
  gstin: gstinSchema.optional(),
  phone: z.string().max(20).optional(),
  currency: z.string().length(3).default("INR"),
  timezone: tz.default("Asia/Kolkata"),
  openTime: hhmm.optional(),
  closeTime: hhmm.optional(),
  /** Invoice number prefix (1–4 letters/digits); default: from the outlet code. */
  invoiceSeries: z.string().trim().regex(/^[A-Z0-9]{1,4}$/, "Invoice series: 1–4 capital letters or digits").optional(),
  /** Customer token prefix (domain/token.ts): 1–4 letters, digits or "-"; empty / null = numbers only. Stored upper case. */
  tokenPrefix: z.union([z.literal(""), z.string().trim().regex(TOKEN_PREFIX_RE, "Token prefix: 1–4 letters, digits or -")]).nullable().optional()
    .transform((v) => (v === undefined ? undefined : v ? v.toUpperCase() : null)),
  /**
   * When the business day starts (outlet time): one calendar for tokens, day close, finance and reports
   * (services/businessDay.ts). Not a column: a change is scheduled (effective-dated) and never moves past days.
   */
  businessDayStartsAt: hhmm.optional(),
  /** Optional business date ("YYYY-MM-DD") from which a business-day / timezone change applies; default: earliest valid. */
  businessDayEffectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Effective date must be YYYY-MM-DD").optional(),
  /** Kitchen display screen in use (services/kitchenDisplay.ts); false = printed kitchen tickets only. */
  kdsEnabled: z.boolean().optional(),
  /** UPI id for the "Scan to pay" QR on proforma bills (payee VPA, e.g. cafe@okaxis); empty / null = no QR. */
  upiVpa: z.union([z.literal(""), z.string().trim().regex(UPI_VPA_RE, "UPI ID looks like name@bank (letters, digits, . - _ before the @)")]).nullable().optional()
    .transform((v) => (v === undefined ? undefined : v ? v : null)),
  /** FSSAI licence / registration number (14 digits), printed on bills; empty / null = not printed. */
  fssaiNo: z.union([z.literal(""), z.string().trim().regex(/^\d{14}$/, "FSSAI number is 14 digits")]).nullable().optional()
    .transform((v) => (v === undefined ? undefined : v ? v : null)),
});

/** A training outlet is chosen when the outlet is created and never changes: a real outlet's history stays real. */
const createOutletSchema = outletSchema.extend({ isTraining: z.boolean().optional() });

export async function createOutlet(ctx: AccessContext, input: z.input<typeof createOutletSchema>, db: Client = prisma) {
  // An effective date means nothing for a new outlet (it has no past); it is ignored.
  const { businessDayStartsAt, businessDayEffectiveFrom, ...data } = createOutletSchema.parse(input);
  void businessDayEffectiveFrom;
  assertCan(ctx, "org.manage");
  return runInTx(db, async (tx) => {
    const outlet = await unique(() => tx.outlet.create({ data: { organizationId: ctx.organizationId, ...data } }), `Outlet code "${data.code}" already exists`);
    // A new outlet has no past: its calendar simply starts with the chosen day start.
    if (businessDayStartsAt && businessDayStartsAt !== DEFAULT_DAY_START) {
      await tx.outletDayRule.create({ data: { organizationId: ctx.organizationId, outletId: outlet.id, effectiveFrom: CALENDAR_ORIGIN, startsAt: businessDayStartsAt, timezone: outlet.timezone, createdById: ctx.userId } });
    }
    await writeAudit(tx, ctx, { action: "CREATE", entityType: "Outlet", entityId: outlet.id, outletId: outlet.id, after: { ...data, businessDayStartsAt: businessDayStartsAt ?? DEFAULT_DAY_START } });
    return outlet;
  });
}

/**
 * Timezone and business-day start are structural (Owner / Admin): they move business-day boundaries. Both are
 * effective-dated through the outlet's day calendar (businessDay.scheduleDayRuleTx): the new zone is shown at once
 * (Outlet.timezone, clocks and labels), but business days follow it only from the effective date, so past days, day
 * closes, tokens and reports keep their dates.
 */
export async function updateOutlet(ctx: AccessContext, outletId: string, patch: Partial<z.input<typeof outletSchema>> & { active?: boolean; onlineOrderingPaused?: boolean }, db: Client = prisma) {
  const { businessDayStartsAt, businessDayEffectiveFrom, ...data } = patchOf(outletSchema).extend({ active: z.boolean().optional(), onlineOrderingPaused: z.boolean().optional() }).parse(patch);
  assertOutletAccess(ctx, outletId);
  assertCan(ctx, "outlet.manage", outletId);
  // Tax identity (GSTIN, invoice series) is structural too: it changes every invoice issued afterwards.
  // The UPI id decides whose account a guest's "Scan to pay" pays into, and the FSSAI number is a legal identity like the
  // GSTIN: both are structural (Owner / Admin), never a Manager's quiet change.
  const structural = data.code !== undefined || data.timezone !== undefined || data.active !== undefined || data.currency !== undefined || data.gstin !== undefined || data.invoiceSeries !== undefined || businessDayStartsAt !== undefined || businessDayEffectiveFrom !== undefined || data.upiVpa !== undefined || data.fssaiNo !== undefined;
  if (structural) assertCan(ctx, "outlet.structure", outletId);
  return runInTx(db, async (tx) => {
    const o = await loadOrg(await tx.outlet.findFirst({ where: { id: outletId, organizationId: ctx.organizationId } }), ctx, "Outlet");
    if (data.invoiceSeries !== undefined || data.code !== undefined) {
      // rc.10: invoice numbers stay unique only if the outlet's series never equals one of its counters' offline series.
      const series = (data.invoiceSeries ?? o.invoiceSeries) || defaultSeries(data.code ?? o.code);
      await assertNotCounterSeries(tx, ctx.organizationId, outletId, series);
    }
    // The calendar change is scheduled first, while the outlet still has its old zone (it pins the past in that zone).
    const dayChange = businessDayStartsAt !== undefined || (data.timezone !== undefined && data.timezone !== o.timezone)
      ? await scheduleDayRuleTx(tx, ctx, outletId, { startsAt: businessDayStartsAt, timezone: data.timezone !== o.timezone ? data.timezone : undefined }, { effectiveFrom: businessDayEffectiveFrom })
      : null;
    const updated = await unique(() => tx.outlet.update({ where: { id: outletId, organizationId: ctx.organizationId }, data }), `Outlet code "${data.code}" already exists`);
    // Kitchen display turned off: paid orders' open tickets are closed now, so no token stays held (kitchenDisplay.ts).
    const ticketsClosedForOrders = o.kdsEnabled && data.kdsEnabled === false ? await closeStaleTicketsTx(tx, ctx, outletId) : 0;
    await writeAudit(tx, ctx, { action: "UPDATE", entityType: "Outlet", entityId: outletId, outletId, before: { code: o.code, name: o.name, timezone: o.timezone, active: o.active, gstin: o.gstin, invoiceSeries: o.invoiceSeries, tokenPrefix: o.tokenPrefix, onlineOrderingPaused: o.onlineOrderingPaused, kdsEnabled: o.kdsEnabled, upiVpa: o.upiVpa, fssaiNo: o.fssaiNo }, after: { ...data, ...(ticketsClosedForOrders ? { ticketsClosedForOrders } : {}) } });
    return { ...updated, ...calendarSummary(await outletDayCalendar(tx, outletId)), scheduledDayChange: dayChange, ticketsClosedForOrders };
  });
}

/**
 * The owner's one-tap switch for guest ordering and table requests at this outlet (Outlet.onlineOrderingPaused).
 * Needs outlet.manage but not a fresh password: it is reversible, changes no money or stock, and is meant for a rush
 * or an outage. Every change is audited by updateOutlet.
 */
export async function getOnlineOrderingState(db: PrismaClient, ctx: AccessContext, outletId: string) {
  assertOutletAccess(ctx, outletId);
  assertCan(ctx, "outlet.manage", outletId);
  const o = await db.outlet.findFirst({ where: { id: outletId, organizationId: ctx.organizationId }, select: { onlineOrderingPaused: true } });
  if (!o) throw new NotFoundError("Outlet not found");
  return { paused: o.onlineOrderingPaused };
}

export async function setOnlineOrderingPaused(ctx: AccessContext, outletId: string, paused: boolean, db: Client = prisma) {
  await updateOutlet(ctx, outletId, { onlineOrderingPaused: paused }, db);
  return { paused };
}

export async function listOutlets(db: PrismaClient, ctx: AccessContext) {
  const outlets = await db.outlet.findMany({
    where: { organizationId: ctx.organizationId, ...(ctx.isOrgWide || ctx.isSuperAdmin ? {} : { id: { in: ctx.outletIds } }) },
    orderBy: [{ code: "asc" }],
    take: 500,
  });
  const cals = await loadDayCalendars(db, outlets.map((o) => o.id));
  return outlets.map((o) => ({ ...o, ...calendarSummary(cals.get(o.id)!) }));
}

// ============================================================
// Floors + tables
// ============================================================

function assertOutletManager(ctx: AccessContext, outletId: string) {
  assertOutletAccess(ctx, outletId);
  assertCan(ctx, "outlet.manage", outletId);
}

async function outletInOrg(tx: Tx, ctx: AccessContext, outletId: string) {
  return loadOrg(await tx.outlet.findFirst({ where: { id: outletId, organizationId: ctx.organizationId } }), ctx, "Outlet");
}

export async function createFloor(ctx: AccessContext, input: { outletId: string; name: string; sortOrder?: number }, db: Client = prisma) {
  const data = z.object({ outletId: z.string(), name: z.string().trim().min(1).max(60), sortOrder: z.number().int().default(0) }).parse(input);
  assertOutletManager(ctx, data.outletId);
  return runInTx(db, async (tx) => {
    await outletInOrg(tx, ctx, data.outletId);
    const f = await unique(() => tx.floor.create({ data: { organizationId: ctx.organizationId, ...data } }), `Floor "${data.name}" already exists`);
    await writeAudit(tx, ctx, { action: "CREATE", entityType: "Floor", entityId: f.id, outletId: data.outletId, after: data });
    return f;
  });
}

const tableSchema = z.object({ outletId: z.string(), code: z.string().trim().min(1).max(20), capacity: z.number().int().min(1).max(50).default(4), floorId: z.string().optional() });

async function assertFloor(tx: Tx, ctx: AccessContext, floorId: string | undefined | null, outletId: string) {
  if (!floorId) return;
  const floor = await tx.floor.findFirst({ where: { id: floorId, organizationId: ctx.organizationId } });
  if (!floor || floor.organizationId !== ctx.organizationId || floor.outletId !== outletId) throw new ValidationError("Floor not in this outlet");
}

export async function createTable(ctx: AccessContext, input: z.input<typeof tableSchema>, db: Client = prisma) {
  const data = tableSchema.parse(input);
  assertOutletManager(ctx, data.outletId);
  return runInTx(db, async (tx) => {
    await outletInOrg(tx, ctx, data.outletId);
    await assertFloor(tx, ctx, data.floorId, data.outletId);
    const t = await unique(() => tx.restaurantTable.create({ data: { organizationId: ctx.organizationId, ...data, status: "AVAILABLE" } }), `Table "${data.code}" already exists at this outlet`);
    await writeAudit(tx, ctx, { action: "CREATE", entityType: "RestaurantTable", entityId: t.id, outletId: data.outletId, after: data });
    return t;
  });
}

async function loadTable(tx: Tx, ctx: AccessContext, tableId: string) {
  return loadOrg(await tx.restaurantTable.findFirst({ where: { id: tableId, organizationId: ctx.organizationId } }), ctx, "Table");
}

export async function updateTable(ctx: AccessContext, tableId: string, patch: { code?: string; capacity?: number; floorId?: string | null }, db: Client = prisma) {
  const data = z.object({ code: z.string().trim().min(1).max(20).optional(), capacity: z.number().int().min(1).max(50).optional(), floorId: z.string().nullable().optional() }).parse(patch);
  return runInTx(db, async (tx) => {
    const t = await loadTable(tx, ctx, tableId);
    assertOutletManager(ctx, t.outletId);
    await assertFloor(tx, ctx, data.floorId, t.outletId);
    if (data.capacity !== undefined && data.capacity < t.capacity) {
      const bigger = await tx.reservation.findFirst({ where: { organizationId: ctx.organizationId, tableId, status: { in: ["BOOKED", "CONFIRMED", "ARRIVED", "SEATED"] }, partySize: { gt: data.capacity } } });
      if (bigger) throw new ValidationError(`An active reservation for ${bigger.partySize} needs this table's capacity`);
    }
    const updated = await unique(() => tx.restaurantTable.update({ where: { id: tableId, organizationId: ctx.organizationId }, data }), `Table "${data.code}" already exists at this outlet`);
    await writeAudit(tx, ctx, { action: "UPDATE", entityType: "RestaurantTable", entityId: tableId, outletId: t.outletId, before: { code: t.code, capacity: t.capacity, floorId: t.floorId }, after: data });
    return updated;
  });
}

/** Operational status change (e.g. CLEANING -> AVAILABLE). Cannot free a table with a running order. */
export async function setTableStatus(ctx: AccessContext, tableId: string, status: string, db: Client = prisma) {
  const to = TableStatus.zod.parse(status);
  return runInTx(db, async (tx) => {
    const t = await loadTable(tx, ctx, tableId);
    assertOutletAccess(ctx, t.outletId);
    if (!can(ctx, "outlet.manage", t.outletId) && !can(ctx, "order.modify", t.outletId)) throw new ForbiddenError("Missing permission to change table status");
    if (to === "AVAILABLE" && (await tx.order.count({ where: { organizationId: ctx.organizationId, tableId, status: { notIn: ["PAID", "CANCELLED", "REFUNDED"] } } }))) throw new ValidationError("Table has an active order");
    const updated = await tx.restaurantTable.update({ where: { id: tableId, organizationId: ctx.organizationId }, data: { status: to } });
    await writeAudit(tx, ctx, { action: "UPDATE", entityType: "RestaurantTable", entityId: tableId, outletId: t.outletId, before: { status: t.status }, after: { status: to } });
    return updated;
  });
}

/** Issue (or rotate) the table's QR token; the previous token stops working immediately. */
export async function rotateTableQr(ctx: AccessContext, tableId: string, db: Client = prisma) {
  return runInTx(db, async (tx) => {
    const t = await loadTable(tx, ctx, tableId);
    assertOutletManager(ctx, t.outletId);
    const qrToken = await issueTableQrToken(tx);
    const updated = await tx.restaurantTable.update({ where: { id: tableId, organizationId: ctx.organizationId }, data: { qrToken } });
    await writeAudit(tx, ctx, { action: "UPDATE", entityType: "RestaurantTable", entityId: tableId, outletId: t.outletId, after: { qrRotated: true } });
    return updated;
  });
}

/**
 * Withdraw the table's QR: its printed code stops working at once (guests see
 * the generic "not valid" message) and the table takes no QR orders until a new
 * code is issued. Staff ordering at the table is unaffected.
 */
export async function revokeTableQr(ctx: AccessContext, tableId: string, db: Client = prisma) {
  return runInTx(db, async (tx) => {
    const t = await loadTable(tx, ctx, tableId);
    assertOutletManager(ctx, t.outletId);
    const updated = await tx.restaurantTable.update({ where: { id: tableId, organizationId: ctx.organizationId }, data: { qrToken: null } });
    await writeAudit(tx, ctx, { action: "UPDATE", entityType: "RestaurantTable", entityId: tableId, outletId: t.outletId, before: { qrIssued: Boolean(t.qrToken) }, after: { qrIssued: false, qrRevoked: true } });
    return updated;
  });
}

// ------------------------------------------------------------------ the restaurant's common QR

/**
 * The outlet's common QR (one code for every table; docs/common-qr-ordering.md).
 * Guests who scan it order without a table; staff assign the table later.
 * Same token rules and namespace as table codes; managed by outlet managers.
 */
async function loadOutletForQr(tx: Tx, ctx: AccessContext, outletId: string) {
  const o = await tx.outlet.findFirst({ where: { id: outletId, organizationId: ctx.organizationId }, select: { id: true, organizationId: true, guestQrToken: true } });
  if (!o || o.organizationId !== ctx.organizationId) throw new NotFoundError("Outlet not found");
  assertOutletAccess(ctx, o.id);
  assertOutletManager(ctx, o.id);
  return o;
}

const commonQrView = (outletId: string, token: string | null) => {
  const base = guestBaseUrl();
  return { outletId, qrToken: token, guestUrl: token && base ? `${base}/t/${encodeURIComponent(token)}` : null };
};

export async function getOutletCommonQr(ctx: AccessContext, outletId: string, db: Client = prisma) {
  return runInTx(db, async (tx) => {
    const o = await loadOutletForQr(tx, ctx, outletId);
    return commonQrView(o.id, o.guestQrToken);
  });
}

/** Issue (or rotate) the outlet's common QR; the previous code stops working immediately. */
export async function rotateOutletCommonQr(ctx: AccessContext, outletId: string, db: Client = prisma) {
  return runInTx(db, async (tx) => {
    const o = await loadOutletForQr(tx, ctx, outletId);
    const guestQrToken = await issueOutletQrToken(tx);
    await tx.outlet.update({ where: { id: o.id, organizationId: ctx.organizationId }, data: { guestQrToken } });
    await writeAudit(tx, ctx, { action: "UPDATE", entityType: "Outlet", entityId: o.id, outletId: o.id, before: { commonQrIssued: Boolean(o.guestQrToken) }, after: { commonQrRotated: true } });
    return commonQrView(o.id, guestQrToken);
  });
}

/** Withdraw the common QR: the printed code stops working at once; table QR codes are unaffected. */
export async function revokeOutletCommonQr(ctx: AccessContext, outletId: string, db: Client = prisma) {
  return runInTx(db, async (tx) => {
    const o = await loadOutletForQr(tx, ctx, outletId);
    await tx.outlet.update({ where: { id: o.id, organizationId: ctx.organizationId }, data: { guestQrToken: null } });
    await writeAudit(tx, ctx, { action: "UPDATE", entityType: "Outlet", entityId: o.id, outletId: o.id, before: { commonQrIssued: Boolean(o.guestQrToken) }, after: { commonQrIssued: false, commonQrRevoked: true } });
    return commonQrView(o.id, null);
  });
}

const floorPlanSchema = z.object({
  outletId: z.string().min(1),
  /** The floor being arranged; null = the tables without a floor. */
  floorId: z.string().min(1).nullable(),
  tables: z
    .array(z.object({ id: z.string().min(1), x: z.number().int().nullable(), y: z.number().int().nullable(), w: z.number().int(), h: z.number().int(), shape: z.enum(TABLE_SHAPES) }))
    .min(1)
    .max(300),
});

/**
 * Save one floor's arrangement (roadmap G-26; outlet.manage). Every table named must be on that floor of that outlet.
 * Placed tables (x and y given) must stay inside the grid and not overlap, counting the floor's other placed tables
 * that are not in the request; a table with x/y null is taken off the plan. One audit row for the whole floor.
 */
export async function saveFloorPlan(ctx: AccessContext, input: z.input<typeof floorPlanSchema>, db: Client = prisma) {
  const data = floorPlanSchema.parse(input);
  assertOutletManager(ctx, data.outletId);
  if (new Set(data.tables.map((t) => t.id)).size !== data.tables.length) throw new ValidationError("A table is named twice");
  return runInTx(db, async (tx) => {
    await outletInOrg(tx, ctx, data.outletId);
    await assertFloor(tx, ctx, data.floorId, data.outletId);
    const onFloor = await tx.restaurantTable.findMany({ where: { organizationId: ctx.organizationId, outletId: data.outletId, floorId: data.floorId }, select: { id: true, code: true, planX: true, planY: true, planW: true, planH: true } });
    const byId = new Map(onFloor.map((t) => [t.id, t]));
    const missing = data.tables.filter((t) => !byId.has(t.id));
    if (missing.length) throw new ValidationError(`${missing.length === 1 ? "A table is" : `${missing.length} tables are`} not on this floor`);
    if (data.tables.some((t) => (t.x === null) !== (t.y === null))) throw new ValidationError("A table needs both a column and a row, or neither");
    const named = new Set(data.tables.map((t) => t.id));
    const placed: PlanRect[] = [
      ...data.tables.filter((t) => t.x !== null).map((t) => ({ id: t.id, label: `Table ${byId.get(t.id)!.code}`, x: t.x!, y: t.y!, w: t.w, h: t.h })),
      ...onFloor.filter((t) => !named.has(t.id) && t.planX !== null && t.planY !== null).map((t) => ({ id: t.id, label: `Table ${t.code}`, x: t.planX!, y: t.planY!, w: t.planW, h: t.planH })),
    ];
    const problems = planProblems(placed);
    if (problems.length) throw new ValidationError(`The plan cannot be saved: ${problems.join("; ")}`, { problems });
    // tenant-scope: every id was loaded above from this organization's outlet and floor
    for (const t of data.tables) await tx.restaurantTable.update({ where: { id: t.id, organizationId: ctx.organizationId }, data: { planX: t.x, planY: t.y, planW: t.w, planH: t.h, planShape: t.shape } });
    await writeAudit(tx, ctx, { action: "UPDATE", entityType: "FloorPlan", entityId: data.floorId ?? data.outletId, outletId: data.outletId, after: { placed: data.tables.filter((t) => t.x !== null).length, offPlan: data.tables.filter((t) => t.x === null).length } });
    return { saved: data.tables.length };
  });
}

export async function listTables(db: PrismaClient, ctx: AccessContext, outletId: string) {
  assertOutletAccess(ctx, outletId);
  if (!can(ctx, "order.view", outletId) && !can(ctx, "reservation.manage", outletId) && !can(ctx, "outlet.manage", outletId)) throw new ForbiddenError("Missing permission to view tables");
  const rows = await db.restaurantTable.findMany({ where: { organizationId: ctx.organizationId, outletId }, orderBy: [{ code: "asc" }], take: 500, include: { floor: { select: { name: true } } } });
  const base = guestBaseUrl();
  return rows.map((t) => ({ ...t, guestUrl: t.qrToken && base ? `${base}/t/${encodeURIComponent(t.qrToken)}` : null }));
}

/**
 * The public address guests' phones open (PUBLIC_BASE_URL). Unset → null: the
 * Tables screen then falls back to the address it is viewed on and warns that a
 * desktop / localhost address is not reachable from a phone.
 */
export function guestBaseUrl(): string | null {
  const v = process.env.PUBLIC_BASE_URL?.trim();
  return v ? v.replace(/\/+$/, "") : null;
}
