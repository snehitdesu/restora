/**
 * Procurement workflow services (procure-to-pay).
 *
 * Purchase Indent -> Purchase Order -> Goods Receipt (posts ledger)
 *   -> Purchase Bill -> Vendor Payment.
 *
 * Every transition validates: current state, actor permission, outlet/org scope,
 * legal transition, and runs side effects transactionally with an audit row.
 * Posting a GRN is idempotent (state guard + unique ledger sourceRef).
 */
import { Prisma, type PrismaClient } from "@prisma/client";
import { z } from "zod";
import {
  INDENT_TRANSITIONS,
  PURCHASE_ORDER_TRANSITIONS,
  GRN_TRANSITIONS,
  PURCHASE_BILL_TRANSITIONS,
  VendorPaymentMethod,
  type IndentStatus,
  type PurchaseOrderStatus,
  type GRNStatus,
  type PurchaseBillStatus,
} from "@/constants/enums";
import { prisma } from "@/server/db/client";
import { type AccessContext, assertOutletAccess, ConflictError, ValidationError, NotFoundError } from "@/server/db/scope";
import { assertOutletInOrg } from "@/server/db/outletGuard";
import { assertCan } from "@/server/auth/rbac";
import { writeAudit } from "@/server/audit/log";
import { appendLedger, resolveUnit, toBaseUnits } from "@/server/services/inventory";
import { idempotentCreate, requestHashOf } from "@/server/services/idempotency";
import { authorizedOutletIds } from "@/server/services/analytics";
import { D, dMul, dDiv, money, moneyAmount, num, qty as roundQty, type Decimalish } from "@/domain/money";
import { type Client, type Tx, runInTx, assertTransition, nextNumber } from "@/server/services/_workflow";
import { materialName } from "@/server/services/displayNames";
import { approvalPlan, getProcurementRules } from "@/server/services/procurementRules";
import { notify } from "@/server/services/notifications";

// ============================================================
// Purchase Indent
// ============================================================

const qtyNum = z.number().positive().max(1_000_000_000);
const rateNum = z.number().nonnegative().max(100_000_000);

const indentSchema = z.object({
  outletId: z.string(),
  number: z.string().optional(),
  departmentId: z.string().optional(),
  lines: z.array(z.object({ materialId: z.string(), qty: qtyNum, unitId: z.string().optional() })).min(1).max(200),
});

/** Every line's material belongs to the org and its unit converts to the base unit. */
async function validateLines(tx: Tx, ctx: AccessContext, lines: Array<{ materialId: string; unitId?: string | null }>) {
  for (const l of lines) await resolveUnit(tx, ctx, l.materialId, l.unitId);
}

export type IndentInput = z.output<typeof indentSchema>;

/** Creation metadata for documents raised by another workflow (the reorder engine). */
export type CreateMeta = { idempotencyKey?: string | null; requestHash?: string | null; source?: string | null; notes?: string | null; audit?: Record<string, unknown> };

export async function createIndent(ctx: AccessContext, input: z.input<typeof indentSchema>, db: Client = prisma) {
  const data = indentSchema.parse(input);
  assertOutletAccess(ctx, data.outletId);
  assertCan(ctx, "indent.create", data.outletId);
  return runInTx(db, (tx) => createIndentInTx(tx, ctx, data));
}

/** The indent create inside the caller's transaction (access already checked by the caller). */
export async function createIndentInTx(tx: Tx, ctx: AccessContext, data: IndentInput, meta: CreateMeta = {}) {
  await assertOutletInOrg(tx, ctx, data.outletId);
  await validateLines(tx, ctx, data.lines);
  const number = data.number ?? (await nextNumber(tx, tx.purchaseIndent, { outletId: data.outletId }, "IND"));
  const indent = await tx.purchaseIndent.create({
    data: {
      // createdAt from the clock computeReorder's "as of now" uses (see createPurchaseOrderInTx).
      organizationId: ctx.organizationId, outletId: data.outletId, number, departmentId: data.departmentId, status: "DRAFT", createdAt: new Date(),
      notes: meta.notes ?? undefined, source: meta.source ?? undefined, idempotencyKey: meta.idempotencyKey ?? undefined, requestHash: meta.requestHash ?? undefined,
      createdById: actor(ctx),
      lines: { create: data.lines.map((l) => ({ organizationId: ctx.organizationId, materialId: l.materialId, qty: l.qty, unitId: l.unitId })) },
    },
  });
  await writeAudit(tx, ctx, { action: "CREATE", entityType: "PurchaseIndent", entityId: indent.id, outletId: data.outletId, after: meta.audit });
  return indent;
}

export function transitionIndent(ctx: AccessContext, indentId: string, to: IndentStatus, db: Client = prisma) {
  return runInTx(db, async (tx) => {
    const indent = await tx.purchaseIndent.findUnique({ where: { id: indentId } });
    if (!indent || indent.organizationId !== ctx.organizationId) throw new NotFoundError("Indent not found");
    assertOutletAccess(ctx, indent.outletId);
    // Whoever may raise an indent may submit it or withdraw it before approval;
    // approving is the approver's, and anything after approval the store's.
    const raiserMove = to === "SUBMITTED" || (to === "CANCELLED" && (indent.status === "DRAFT" || indent.status === "SUBMITTED"));
    assertCan(ctx, to === "APPROVED" ? "purchase.approve" : raiserMove ? "indent.create" : "purchase.create", indent.outletId);
    assertTransition(INDENT_TRANSITIONS, indent.status as IndentStatus, to, "indent");
    const updated = await tx.purchaseIndent.update({
      where: { organizationId: ctx.organizationId, id: indentId },
      data: { status: to, approvedById: to === "APPROVED" ? actor(ctx) : undefined },
    });
    await writeAudit(tx, ctx, { action: to === "APPROVED" ? "APPROVE" : "UPDATE", entityType: "PurchaseIndent", entityId: indentId, outletId: indent.outletId, before: { status: indent.status }, after: { status: to } });
    return updated;
  });
}

// ============================================================
// Purchase Order
// ============================================================

const poSchema = z.object({
  outletId: z.string(),
  vendorId: z.string(),
  /** An APPROVED indent this PO fulfils (same outlet); raising the PO closes it. */
  indentId: z.string().optional(),
  number: z.string().optional(),
  expectedDate: z.coerce.date().optional(),
  notes: z.string().max(1000).optional(),
  lines: z.array(z.object({ materialId: z.string(), qty: qtyNum, rate: rateNum, taxPct: z.number().min(0).max(100).default(0), unitId: z.string().optional() })).min(1).max(200),
});

function poTotals(lines: Array<{ qty: number; rate: number; taxPct: number }>) {
  let subtotal = D(0), tax = D(0);
  for (const l of lines) {
    const net = dMul(l.qty, l.rate);
    subtotal = subtotal.plus(net);
    tax = tax.plus(dMul(net, dDiv(l.taxPct, 100)));
  }
  return { subtotal: money(subtotal), tax: money(tax), total: money(subtotal.plus(tax)) };
}

export async function createPurchaseOrder(ctx: AccessContext, input: z.input<typeof poSchema>, db: Client = prisma, idempotencyKey?: string) {
  const data = poSchema.parse(input);
  assertOutletAccess(ctx, data.outletId);
  assertCan(ctx, "purchase.create", data.outletId);
  return idempotentCreate({
    key: idempotencyKey,
    hash: requestHashOf(ctx, "purchase-order", data),
    findPrior: (key) => prisma.purchaseOrder.findUnique({ where: { organizationId_idempotencyKey: { organizationId: ctx.organizationId, idempotencyKey: key } } }),
    create: (key, hash) => runInTx(db, (tx) => createPurchaseOrderInTx(tx, ctx, data, { idempotencyKey: key, requestHash: hash })),
  });
}

export type PurchaseOrderInput = z.output<typeof poSchema>;
export const parsePurchaseOrderInput = (input: z.input<typeof poSchema>): PurchaseOrderInput => poSchema.parse(input);
export const parseIndentInput = (input: z.input<typeof indentSchema>): IndentInput => indentSchema.parse(input);

/**
 * The PO create inside the caller's transaction (access already checked by the
 * caller): the same validation, vendor approval gate ("buy" needs an ACTIVE
 * vendor) and audit as a hand-made PO.
 */
export async function createPurchaseOrderInTx(tx: Tx, ctx: AccessContext, data: PurchaseOrderInput, meta: CreateMeta = {}) {
  await assertOutletInOrg(tx, ctx, data.outletId);
  await ensureVendor(tx, ctx, data.vendorId, "buy");
  await validateLines(tx, ctx, data.lines);
  if (data.indentId) {
    const indent = await tx.purchaseIndent.findUnique({ where: { id: data.indentId } });
    if (!indent || indent.organizationId !== ctx.organizationId) throw new NotFoundError("Indent not found");
    if (indent.outletId !== data.outletId) throw new ValidationError("The indent belongs to a different outlet");
    if (indent.status !== "APPROVED") throw new ValidationError(`Only an APPROVED indent can be ordered (it is ${indent.status})`);
  }
  const number = data.number ?? (await nextNumber(tx, tx.purchaseOrder, { outletId: data.outletId }, "PO"));
  const totals = poTotals(data.lines.map((l) => ({ qty: l.qty, rate: l.rate, taxPct: l.taxPct ?? 0 })));
  const po = await tx.purchaseOrder.create({
    data: {
      // createdAt from the JavaScript clock, not the Prisma engine's @default(now()): computeReorder counts documents
      // with createdAt <= a JavaScript "now", and on Windows the engine clock runs a few ms ahead, so a PO just raised
      // would not yet count as incoming.
      organizationId: ctx.organizationId, outletId: data.outletId, number, vendorId: data.vendorId, status: "DRAFT", indentId: data.indentId, createdAt: new Date(),
      idempotencyKey: meta.idempotencyKey ?? null, requestHash: meta.requestHash ?? null, source: meta.source ?? undefined,
      expectedDate: data.expectedDate, notes: data.notes, subtotal: totals.subtotal, tax: totals.tax, total: totals.total, createdById: actor(ctx),
      lines: { create: data.lines.map((l) => ({ organizationId: ctx.organizationId, materialId: l.materialId, qty: l.qty, rate: l.rate, taxPct: l.taxPct ?? 0, unitId: l.unitId })) },
    },
  });
  if (data.indentId) {
    await tx.purchaseIndent.update({ where: { organizationId: ctx.organizationId, id: data.indentId }, data: { status: "CLOSED" } });
    await writeAudit(tx, ctx, { action: "UPDATE", entityType: "PurchaseIndent", entityId: data.indentId, outletId: data.outletId, before: { status: "APPROVED" }, after: { status: "CLOSED", purchaseOrderId: po.id } });
  }
  await writeAudit(tx, ctx, { action: "CREATE", entityType: "PurchaseOrder", entityId: po.id, outletId: data.outletId, after: { indentId: data.indentId, ...meta.audit } });
  return po;
}

/**
 * States a person may move a PO to. PARTIAL / RECEIVED are set only by posting
 * GRNs and BILLED only by billing — never by hand.
 */
const MANUAL_PO_TARGETS: ReadonlySet<PurchaseOrderStatus> = new Set(["SUBMITTED", "APPROVED", "ORDERED", "CLOSED", "CANCELLED"]);

/** A line an approver has not taken off the order. */
export const isActiveLine = (l: { lineStatus?: string | null }) => (l.lineStatus ?? "ACTIVE") === "ACTIVE";

/**
 * Manual PO transitions (submit / approve / order / close / cancel). Receiving and billing states are derived.
 *
 * Approval rules (procurementRules.ts): an order at or below the organization's small-order limit is approved the moment it
 * is submitted; at or above its large-order limit it needs two different approvers: the first approval is recorded and the
 * order stays SUBMITTED, the second (by someone else) approves it. A line review that changes the total is judged afresh.
 */
export function transitionPurchaseOrder(ctx: AccessContext, poId: string, to: PurchaseOrderStatus, db: Client = prisma) {
  return runInTx(db, async (tx) => {
    const po = await tx.purchaseOrder.findUnique({ where: { id: poId }, include: { lines: true } });
    if (!po || po.organizationId !== ctx.organizationId) throw new NotFoundError("PO not found");
    assertOutletAccess(ctx, po.outletId);
    assertCan(ctx, to === "APPROVED" ? "purchase.approve" : "purchase.create", po.outletId);
    if (!MANUAL_PO_TARGETS.has(to)) throw new ValidationError(`A purchase order becomes ${to} by receiving or billing goods, not by hand`);
    assertTransition(PURCHASE_ORDER_TRANSITIONS, po.status as PurchaseOrderStatus, to, "purchase order");
    if (to === "CANCELLED") {
      if (po.lines.some((l) => D(l.receivedQty).gt(0))) throw new ValidationError("Goods were received against this PO; close it instead of cancelling");
      const posted = await tx.goodsReceipt.count({ where: { organizationId: ctx.organizationId, poId, status: "POSTED" } });
      if (posted > 0) throw new ValidationError("A posted GRN exists for this PO; close it instead of cancelling");
    }
    // A vendor dropped after the PO was raised cannot be bought from.
    if (to === "SUBMITTED" || to === "APPROVED" || to === "ORDERED") await ensureVendor(tx, ctx, po.vendorId, "buy");
    const rules = to === "APPROVED" || to === "SUBMITTED" ? await getProcurementRules(tx, ctx.organizationId) : null;

    if (to === "APPROVED" && rules && approvalPlan(po.total, { autoApproveBelow: rules.autoApproveBelow, dualApprovalAtOrAbove: rules.dualApprovalAtOrAbove }) === "DUAL") {
      // Two different people: the first approval waits, the second one completes it.
      if (!po.firstApprovedById) {
        const first = await tx.purchaseOrder.update({ where: { organizationId: ctx.organizationId, id: poId }, data: { firstApprovedById: ctx.userId, firstApprovedAt: new Date() } });
        await writeAudit(tx, ctx, { action: "APPROVE", entityType: "PurchaseOrder", entityId: poId, outletId: po.outletId, before: { status: po.status }, after: { status: po.status, approval: "1 of 2", limit: rules.dualApprovalAtOrAbove } });
        await notify.purchaseApproval(tx, ctx, po.outletId, `${po.number}: second approval needed`);
        return first;
      }
      if (po.firstApprovedById === ctx.userId) throw new ValidationError("This order needs a second, different approver: you gave the first approval");
    }

    const updated = await tx.purchaseOrder.update({
      where: { organizationId: ctx.organizationId, id: poId },
      data: { status: to, approvedById: to === "APPROVED" ? actor(ctx) : undefined, approvedAt: to === "APPROVED" ? new Date() : undefined },
    });
    await writeAudit(tx, ctx, { action: to === "APPROVED" ? "APPROVE" : to === "CANCELLED" ? "VOID" : "UPDATE", entityType: "PurchaseOrder", entityId: poId, outletId: po.outletId, before: { status: po.status }, after: { status: to, ...(to === "APPROVED" && po.firstApprovedById ? { approval: "2 of 2", firstApprovedById: po.firstApprovedById } : {}) } });

    // Small order: nobody has to approve it by hand.
    if (to === "SUBMITTED" && rules && approvalPlan(po.total, { autoApproveBelow: rules.autoApproveBelow, dualApprovalAtOrAbove: rules.dualApprovalAtOrAbove }) === "AUTO") {
      const auto = await tx.purchaseOrder.update({ where: { organizationId: ctx.organizationId, id: poId }, data: { status: "APPROVED", approvedAt: new Date(), autoApproved: true } });
      await writeAudit(tx, ctx, { action: "APPROVE", entityType: "PurchaseOrder", entityId: poId, outletId: po.outletId, before: { status: "SUBMITTED" }, after: { status: "APPROVED", auto: true, limit: rules.autoApproveBelow } });
      return auto;
    }
    // Waiting for an approver: tell the people who can approve at this outlet.
    if (to === "SUBMITTED") await notify.purchaseApproval(tx, ctx, po.outletId, po.number);
    return updated;
  });
}

// ------------------------------------------------------------
// Line-level review before approval (audit PP-06)
// ------------------------------------------------------------

const reviewSchema = z.object({
  lines: z.array(z.object({
    lineId: z.string().min(1),
    /** REJECT takes the line off the order; KEEP leaves it on (or puts a rejected line back), with an optional new quantity. */
    action: z.enum(["KEEP", "REJECT"]),
    qty: qtyNum.optional(),
  }).strict()).min(1).max(200),
  note: z.string().trim().max(300).optional(),
}).strict();

/**
 * The approver goes through a submitted order line by line: change a quantity, take a line off, put one back. The order's
 * totals are recomputed from the lines that stay; the quantity as raised is kept on the line. At least one line must stay. A
 * review after the first of two approvals clears that approval (the order is not the one that was approved). This does not
 * approve anything by itself: approving is the ordinary transition afterwards.
 */
export async function reviewPurchaseOrder(ctx: AccessContext, poId: string, input: z.input<typeof reviewSchema>, db: Client = prisma) {
  const data = reviewSchema.parse(input);
  return runInTx(db, async (tx) => {
    const po = await tx.purchaseOrder.findUnique({ where: { id: poId }, include: { lines: true } });
    if (!po || po.organizationId !== ctx.organizationId) throw new NotFoundError("PO not found");
    assertOutletAccess(ctx, po.outletId);
    assertCan(ctx, "purchase.approve", po.outletId);
    if (po.status !== "SUBMITTED") throw new ValidationError(`Only a submitted order can be reviewed (this one is ${po.status.toLowerCase()})`);
    const byId = new Map(po.lines.map((l) => [l.id, l]));
    const seen = new Set<string>();
    const changes: Array<Record<string, unknown>> = [];
    for (const c of data.lines) {
      const line = byId.get(c.lineId);
      if (!line) throw new ValidationError("A line to review is not on this purchase order");
      if (seen.has(c.lineId)) throw new ValidationError("A line is listed twice");
      seen.add(c.lineId);
      if (c.action === "REJECT" && c.qty !== undefined) throw new ValidationError("A rejected line has no quantity");
      const patch: { lineStatus?: string; qty?: Prisma.Decimal; requestedQty?: Prisma.Decimal } = {};
      if (c.action === "REJECT" && isActiveLine(line)) patch.lineStatus = "REJECTED";
      if (c.action === "KEEP" && !isActiveLine(line)) patch.lineStatus = "ACTIVE";
      if (c.action === "KEEP" && c.qty !== undefined && !D(c.qty).eq(D(line.qty))) {
        patch.qty = D(c.qty);
        if (!line.requestedQty) patch.requestedQty = D(line.qty);
      }
      if (!Object.keys(patch).length) continue;
      await tx.purchaseOrderLine.update({ where: { organizationId: ctx.organizationId, id: line.id }, data: patch });
      changes.push({ lineId: line.id, materialId: line.materialId, ...(patch.lineStatus ? { status: patch.lineStatus } : {}), ...(patch.qty ? { qty: { from: D(line.qty).toString(), to: patch.qty.toString() } } : {}) });
    }
    if (!changes.length) throw new ValidationError("Nothing to change");
    const lines = await tx.purchaseOrderLine.findMany({ where: { organizationId: ctx.organizationId, poId } });
    const active = lines.filter(isActiveLine);
    if (!active.length) throw new ValidationError("At least one line has to stay on the order; to turn it down altogether, cancel it");
    const totals = poTotals(active.map((l) => ({ qty: Number(l.qty), rate: Number(l.rate), taxPct: Number(l.taxPct) })));
    const clearedFirst = Boolean(po.firstApprovedById);
    const updated = await tx.purchaseOrder.update({ where: { organizationId: ctx.organizationId, id: poId }, data: { subtotal: totals.subtotal, tax: totals.tax, total: totals.total, firstApprovedById: null, firstApprovedAt: null } });
    await writeAudit(tx, ctx, { action: "UPDATE", entityType: "PurchaseOrder", entityId: poId, outletId: po.outletId, before: { total: money(po.total).toFixed(2) }, after: { review: changes, total: money(updated.total).toFixed(2), note: data.note, ...(clearedFirst ? { firstApprovalCleared: true } : {}) } });
    return tx.purchaseOrder.findUniqueOrThrow({ where: { organizationId: ctx.organizationId, id: poId }, include: { lines: true } });
  });
}

// ============================================================
// Goods Receipt (GRN) — posts the inventory ledger
// ============================================================

const grnSchema = z.object({
  outletId: z.string(),
  vendorId: z.string(),
  poId: z.string().optional(),
  number: z.string().optional(),
  notes: z.string().max(1000).optional(),
  lines: z.array(z.object({
    materialId: z.string(), qty: qtyNum, rate: rateNum,
    /** Rejected at the door (damaged / not acceptable): never enters stock, never billable. */
    damagedQty: z.number().nonnegative().max(1_000_000_000).default(0), batchNo: z.string().max(100).optional(), expiryDate: z.coerce.date().optional(), fssaiLot: z.string().trim().max(40).regex(/^[A-Za-z0-9][\w./ -]*$/, "Lot code: letters, digits and . / - _ only").optional(), unitId: z.string().optional(),
  })).min(1).max(200),
});

/** POs goods can be received against. */
const RECEIVABLE_PO: ReadonlySet<string> = new Set(["APPROVED", "ORDERED", "PARTIAL"]);

/**
 * Accepted (good) base quantity per material still open on a PO:
 * Σ over its lines of (ordered − received) × line unit factor.
 */
async function poOutstandingBase(tx: Tx, ctx: AccessContext, po: { lines: Array<{ materialId: string; qty: Decimalish; receivedQty: Decimalish; unitId: string | null; lineStatus?: string | null }> }) {
  const open = new Map<string, Prisma.Decimal>();
  for (const l of po.lines.filter(isActiveLine)) {
    const { factor } = await resolveUnit(tx, ctx, l.materialId, l.unitId);
    const rest = D(l.qty).minus(D(l.receivedQty));
    open.set(l.materialId, (open.get(l.materialId) ?? D(0)).plus(rest.gt(0) ? rest.times(factor) : D(0)));
  }
  return open;
}

/** Accepted (good) base quantity per material on a GRN, plus each line converted. */
async function grnGoodBase(tx: Tx, ctx: AccessContext, lines: Array<{ id?: string; materialId: string; qty: Decimalish; damagedQty: Decimalish; rate: Decimalish; unitId?: string | null }>) {
  const byMaterial = new Map<string, Prisma.Decimal>();
  const converted = [];
  for (const l of lines) {
    const good = D(l.qty).minus(D(l.damagedQty));
    const base = await toBaseUnits(tx, ctx, l.materialId, good, l.unitId, l.rate);
    converted.push({ line: l, good, base });
    if (good.gt(0)) byMaterial.set(l.materialId, (byMaterial.get(l.materialId) ?? D(0)).plus(base.qty));
  }
  return { byMaterial, converted };
}

/** The PO checks shared by GRN creation and posting. */
async function assertReceivableAgainstPo(tx: Tx, ctx: AccessContext, poId: string, grn: { outletId: string; vendorId: string }, goodByMaterial: Map<string, Prisma.Decimal>) {
  const po = await tx.purchaseOrder.findUnique({ where: { id: poId }, include: { lines: true } });
  if (!po || po.organizationId !== ctx.organizationId || po.outletId !== grn.outletId) throw new ValidationError("PO not valid for this outlet");
  if (po.vendorId !== grn.vendorId) throw new ValidationError("The GRN vendor does not match the purchase order's vendor");
  if (!RECEIVABLE_PO.has(po.status)) throw new ValidationError(`Goods cannot be received against a ${po.status} purchase order`);
  const open = await poOutstandingBase(tx, ctx, po);
  for (const [materialId, good] of goodByMaterial) {
    if (!po.lines.some((l) => isActiveLine(l) && l.materialId === materialId)) throw new ValidationError(`${await materialName(tx, ctx, materialId)} is not on purchase order ${po.number}`);
    const left = open.get(materialId) ?? D(0);
    if (good.gt(left)) throw new ValidationError(`Receiving ${roundQty(good).toString()} of ${await materialName(tx, ctx, materialId)} exceeds the ${roundQty(left).toString()} still open on ${po.number} (base units)`);
  }
  return po;
}

export async function createGRN(ctx: AccessContext, input: z.input<typeof grnSchema>, db: Client = prisma, idempotencyKey?: string) {
  const data = grnSchema.parse(input);
  assertOutletAccess(ctx, data.outletId);
  assertCan(ctx, "grn.create", data.outletId);
  for (const l of data.lines) if ((l.damagedQty ?? 0) > l.qty) throw new ValidationError(`Rejected/damaged quantity cannot exceed the delivered quantity (${await materialName(db, ctx, l.materialId)})`);
  return idempotentCreate({
    key: idempotencyKey,
    hash: requestHashOf(ctx, "grn", data),
    findPrior: (key) => prisma.goodsReceipt.findUnique({ where: { organizationId_idempotencyKey: { organizationId: ctx.organizationId, idempotencyKey: key } } }),
    create: (key, hash) => runInTx(db, async (tx) => {
      await assertOutletInOrg(tx, ctx, data.outletId);
      await ensureVendor(tx, ctx, data.vendorId, "buy");
      const { byMaterial } = await grnGoodBase(tx, ctx, data.lines.map((l) => ({ ...l, damagedQty: l.damagedQty ?? 0 }))); // validates materials + units
      if (data.poId) await assertReceivableAgainstPo(tx, ctx, data.poId, data, byMaterial);
      const number = data.number ?? (await nextNumber(tx, tx.goodsReceipt, { outletId: data.outletId }, "GRN"));
      const now = new Date();
      const grn = await tx.goodsReceipt.create({
        data: {
          // createdAt from the clock computeReorder's "as of now" uses (see createPurchaseOrderInTx); receivedAt from the
          // same instant, the clock businessInsights' price window compares it with (BUG-01).
          organizationId: ctx.organizationId, outletId: data.outletId, number, poId: data.poId, vendorId: data.vendorId, status: "DRAFT", createdAt: now, receivedAt: now, notes: data.notes, createdById: actor(ctx), idempotencyKey: key, requestHash: hash,
          lines: { create: data.lines.map((l) => ({ organizationId: ctx.organizationId, materialId: l.materialId, qty: l.qty, rate: l.rate, damagedQty: l.damagedQty ?? 0, batchNo: l.batchNo, expiryDate: l.expiryDate, fssaiLot: l.fssaiLot, unitId: l.unitId })) },
        },
      });
      await writeAudit(tx, ctx, { action: "CREATE", entityType: "GoodsReceipt", entityId: grn.id, outletId: data.outletId });
      return grn;
    }),
  });
}

/**
 * Post a GRN: DRAFT -> POSTED. Each line's accepted quantity (delivered −
 * rejected) is converted to the material's base unit and written as a
 * PURCHASE_RECEIPT row at the base-unit rate (rate ÷ factor), so the value and
 * the weighted-average cost are exact. The PO is re-validated here (status,
 * vendor, open quantity) because other GRNs may have been posted since this
 * one was drafted; its received quantities and PARTIAL/RECEIVED status follow.
 * Idempotent: a posted GRN is returned as is; each line's ledger sourceRef
 * `grn:<grn>:<line>` is unique (several lines/batches of one material are fine).
 */
export function postGRN(ctx: AccessContext, grnId: string, db: Client = prisma) {
  return runInTx(db, async (tx) => {
    const grn = await tx.goodsReceipt.findUnique({ where: { id: grnId }, include: { lines: true } });
    if (!grn || grn.organizationId !== ctx.organizationId) throw new NotFoundError("GRN not found");
    assertOutletAccess(ctx, grn.outletId);
    assertCan(ctx, "grn.create", grn.outletId);
    if (grn.status === "POSTED") return grn; // idempotent no-op
    assertTransition(GRN_TRANSITIONS, grn.status as GRNStatus, "POSTED", "GRN");

    const { byMaterial, converted } = await grnGoodBase(tx, ctx, grn.lines);
    if (grn.poId) await assertReceivableAgainstPo(tx, ctx, grn.poId, grn, byMaterial);

    for (const { line, good, base } of converted) {
      if (good.lte(0)) continue; // fully rejected line: nothing enters stock
      await appendLedger(tx, ctx, {
        outletId: grn.outletId, materialId: line.materialId, unitId: base.baseUnitId, magnitude: base.qty, rate: base.rate,
        batchNo: (line as { batchNo?: string | null }).batchNo ?? undefined, expiryDate: (line as { expiryDate?: Date | null }).expiryDate ?? undefined, fssaiLot: (line as { fssaiLot?: string | null }).fssaiLot ?? undefined,
        txnType: "PURCHASE_RECEIPT", sourceType: "GRN", sourceId: grn.id, sourceRef: `grn:${grn.id}:${line.id}`, note: `GRN ${grn.number}`,
      });
    }

    if (grn.poId) await updatePoOnReceipt(tx, ctx, grn.poId, byMaterial);

    const updated = await tx.goodsReceipt.update({ where: { organizationId: ctx.organizationId, id: grnId }, data: { status: "POSTED", postedAt: new Date() } });
    await writeAudit(tx, ctx, {
      action: "INVENTORY_MOVEMENT", entityType: "GoodsReceipt", entityId: grnId, outletId: grn.outletId,
      after: { status: "POSTED", lines: converted.map((c) => ({ materialId: c.line.materialId, accepted: c.good.toString(), rejected: D(c.line.damagedQty).toString(), baseQty: c.base.qty.toString() })) },
    });
    return updated;
  });
}

/**
 * Add the accepted base quantities to the PO's lines (filling each line of a
 * material in order, converted to that line's unit) and derive its status.
 */
async function updatePoOnReceipt(tx: Tx, ctx: AccessContext, poId: string, received: Map<string, Prisma.Decimal>) {
  const po = await tx.purchaseOrder.findUnique({ where: { id: poId }, include: { lines: { orderBy: { id: "asc" } } } });
  if (!po || po.organizationId !== ctx.organizationId) return;
  for (const [materialId, goodBase] of received) {
    let left = goodBase;
    for (const line of po.lines.filter((l) => isActiveLine(l) && l.materialId === materialId)) {
      if (left.lte(0)) break;
      const { factor } = await resolveUnit(tx, ctx, line.materialId, line.unitId);
      const openBase = D(line.qty).minus(D(line.receivedQty)).times(factor);
      if (openBase.lte(0)) continue;
      const take = Prisma.Decimal.min(left, openBase);
      await tx.purchaseOrderLine.update({ where: { organizationId: ctx.organizationId, id: line.id }, data: { receivedQty: roundQty(D(line.receivedQty).plus(take.div(factor))) } });
      left = left.minus(take);
    }
  }
  const fresh = await tx.purchaseOrder.findUniqueOrThrow({ where: { organizationId: ctx.organizationId, id: poId }, include: { lines: true } });
  const live = fresh.lines.filter(isActiveLine);
  const allReceived = live.every((l) => D(l.receivedQty).gte(D(l.qty)));
  const anyReceived = live.some((l) => D(l.receivedQty).gt(0));
  const next = allReceived ? "RECEIVED" : anyReceived ? "PARTIAL" : fresh.status;
  if (next !== fresh.status) {
    await tx.purchaseOrder.update({ where: { organizationId: ctx.organizationId, id: poId }, data: { status: next } });
    await writeAudit(tx, ctx, { action: "UPDATE", entityType: "PurchaseOrder", entityId: poId, outletId: fresh.outletId, before: { status: fresh.status }, after: { status: next, via: "goods receipt" } });
  }
}

// ============================================================
// Purchase Bill
// ============================================================

const billSchema = z.object({
  outletId: z.string(),
  vendorId: z.string(),
  grnId: z.string().optional(),
  number: z.string().optional(),
  /** The vendor's invoice number: one bill per (vendor, invoice number). */
  vendorInvoiceNo: z.string().trim().min(1).max(64).optional(),
  dueDate: z.coerce.date().optional(),
  /** Against a GRN, a line's qty is in the unit the goods were received in. */
  lines: z.array(z.object({ materialId: z.string(), qty: qtyNum, rate: rateNum, taxPct: z.number().min(0).max(100).default(0) })).min(1).max(200),
});

/**
 * Three-way match against the GRN: only materials on the GRN, and for each
 * material at most the accepted quantity not yet on another live bill of this
 * GRN (so the same received quantity is never billed twice).
 */
async function assertBillableAgainstGrn(tx: Tx, ctx: AccessContext, grnId: string, bill: { outletId: string; vendorId: string; lines: Array<{ materialId: string; qty: number }> }) {
  const grn = await tx.goodsReceipt.findUnique({ where: { id: grnId }, include: { lines: true } });
  if (!grn || grn.organizationId !== ctx.organizationId) throw new NotFoundError("GRN not found");
  if (grn.outletId !== bill.outletId || grn.vendorId !== bill.vendorId) throw new ValidationError("GRN belongs to a different outlet or vendor");
  if (grn.status !== "POSTED") throw new ValidationError("Only a posted GRN can be billed");
  const accepted = new Map<string, Prisma.Decimal>();
  const units = new Map<string, Set<string>>();
  for (const l of grn.lines) {
    accepted.set(l.materialId, (accepted.get(l.materialId) ?? D(0)).plus(D(l.qty).minus(D(l.damagedQty))));
    units.set(l.materialId, (units.get(l.materialId) ?? new Set()).add(l.unitId ?? ""));
  }
  const billed = await tx.purchaseBillLine.findMany({ where: { organizationId: ctx.organizationId, bill: { grnId, status: { not: "CANCELLED" } } }, select: { materialId: true, qty: true } });
  const already = new Map<string, Prisma.Decimal>();
  for (const b of billed) already.set(b.materialId, (already.get(b.materialId) ?? D(0)).plus(D(b.qty)));
  const asked = new Map<string, Prisma.Decimal>();
  for (const l of bill.lines) asked.set(l.materialId, (asked.get(l.materialId) ?? D(0)).plus(D(l.qty)));
  for (const [materialId, qty] of asked) {
    if (!accepted.has(materialId)) throw new ValidationError(`${await materialName(tx, ctx, materialId)} was not received on GRN ${grn.number}`);
    if ((units.get(materialId)?.size ?? 0) > 1) throw new ValidationError(`${await materialName(tx, ctx, materialId)} was received in several units on GRN ${grn.number}; bill it from separate GRNs`);
    const open = accepted.get(materialId)!.minus(already.get(materialId) ?? D(0));
    if (qty.gt(open)) throw new ValidationError(`Billing ${qty.toString()} of ${await materialName(tx, ctx, materialId)} exceeds the ${open.lt(0) ? "0" : open.toString()} received and not yet billed on GRN ${grn.number}`);
  }
  return grn;
}

export async function createPurchaseBill(ctx: AccessContext, input: z.input<typeof billSchema>, db: Client = prisma, idempotencyKey?: string) {
  const data = billSchema.parse(input);
  assertOutletAccess(ctx, data.outletId);
  assertCan(ctx, "bill.manage", data.outletId);
  return idempotentCreate({
    key: idempotencyKey,
    hash: requestHashOf(ctx, "purchase-bill", data),
    findPrior: (key) => prisma.purchaseBill.findUnique({ where: { organizationId_idempotencyKey: { organizationId: ctx.organizationId, idempotencyKey: key } } }),
    create: (key, hash) => runInTx(db, async (tx) => {
      await assertOutletInOrg(tx, ctx, data.outletId);
      await ensureVendor(tx, ctx, data.vendorId, data.grnId ? "bill-received" : "buy");
      await validateLines(tx, ctx, data.lines);
      if (data.vendorInvoiceNo) {
        const dup = await tx.purchaseBill.findUnique({ where: { organizationId_vendorId_vendorInvoiceNo: { organizationId: ctx.organizationId, vendorId: data.vendorId, vendorInvoiceNo: data.vendorInvoiceNo } } });
        if (dup) throw new ConflictError(`Vendor invoice ${data.vendorInvoiceNo} is already recorded as bill ${dup.number}`);
      }
      const grn = data.grnId ? await assertBillableAgainstGrn(tx, ctx, data.grnId, data) : null;
      const number = data.number ?? (await nextNumber(tx, tx.purchaseBill, { outletId: data.outletId }, "BILL"));
      const totals = poTotals(data.lines.map((l) => ({ qty: l.qty, rate: l.rate, taxPct: l.taxPct ?? 0 })));
      const bill = await tx.purchaseBill.create({
        data: {
          organizationId: ctx.organizationId, outletId: data.outletId, number, vendorId: data.vendorId, grnId: data.grnId, vendorInvoiceNo: data.vendorInvoiceNo, idempotencyKey: key, requestHash: hash,
          dueDate: data.dueDate, subtotal: totals.subtotal, tax: totals.tax, total: totals.total, paidAmount: 0, status: "OPEN", createdById: actor(ctx),
          lines: { create: data.lines.map((l) => ({ organizationId: ctx.organizationId, materialId: l.materialId, qty: l.qty, rate: l.rate, taxPct: l.taxPct ?? 0 })) },
        },
      });
      // Billing state of the PO is derived: BILLED once received in full and billed.
      if (grn?.poId) {
        const po = await tx.purchaseOrder.findUnique({ where: { organizationId: ctx.organizationId, id: grn.poId } });
        if (po && po.status === "RECEIVED") {
          await tx.purchaseOrder.update({ where: { organizationId: ctx.organizationId, id: po.id }, data: { status: "BILLED" } });
          await writeAudit(tx, ctx, { action: "UPDATE", entityType: "PurchaseOrder", entityId: po.id, outletId: po.outletId, before: { status: "RECEIVED" }, after: { status: "BILLED", via: "purchase bill" } });
        }
      }
      await writeAudit(tx, ctx, { action: "CREATE", entityType: "PurchaseBill", entityId: bill.id, outletId: data.outletId, after: { total: totals.total.toString(), grnId: data.grnId, vendorInvoiceNo: data.vendorInvoiceNo } });
      return bill;
    }),
  }).catch((e) => {
    // Two clerks entering the same vendor invoice at once: the unique index decides.
    if ((e as { code?: string })?.code === "P2002" && data.vendorInvoiceNo) throw new ConflictError(`Vendor invoice ${data.vendorInvoiceNo} is already recorded`);
    throw e;
  });
}

export function cancelPurchaseBill(ctx: AccessContext, billId: string, db: Client = prisma) {
  return runInTx(db, async (tx) => {
    const bill = await tx.purchaseBill.findUnique({ where: { id: billId }, include: { payments: true } });
    if (!bill || bill.organizationId !== ctx.organizationId) throw new NotFoundError("Bill not found");
    assertOutletAccess(ctx, bill.outletId);
    assertCan(ctx, "bill.manage", bill.outletId);
    assertTransition(PURCHASE_BILL_TRANSITIONS, bill.status as PurchaseBillStatus, "CANCELLED", "bill");
    if (bill.payments.some((p) => !p.reversedAt)) throw new ValidationError("Cannot cancel a bill that has payments (reverse them first)");
    const updated = await tx.purchaseBill.update({ where: { organizationId: ctx.organizationId, id: billId }, data: { status: "CANCELLED" } });
    await writeAudit(tx, ctx, { action: "VOID", entityType: "PurchaseBill", entityId: billId, outletId: bill.outletId });
    return updated;
  });
}

// ============================================================
// Vendor Payment (reduces the bill's outstanding balance)
// ============================================================

const vendorPaySchema = z.object({
  outletId: z.string(),
  vendorId: z.string(),
  billId: z.string().optional(),
  amount: moneyAmount(z.number().positive()),
  method: VendorPaymentMethod.zod.default("BANK"),
  reference: z.string().optional(),
  idempotencyKey: z.string().min(8).max(100).optional(),
});

export async function payVendor(ctx: AccessContext, input: z.input<typeof vendorPaySchema>, db: Client = prisma) {
  const data = vendorPaySchema.parse(input);
  assertOutletAccess(ctx, data.outletId);
  assertCan(ctx, "vendor.pay", data.outletId);
  return runInTx(db, async (tx) => {
    await ensureVendor(tx, ctx, data.vendorId);
    // Replay of the same request (retry / double submit) returns the original payment.
    if (data.idempotencyKey) {
      const prior = await tx.vendorPayment.findUnique({ where: { organizationId_idempotencyKey: { organizationId: ctx.organizationId, idempotencyKey: data.idempotencyKey } } });
      if (prior) {
        if (prior.vendorId !== data.vendorId || prior.billId !== (data.billId ?? null) || !D(prior.amount).eq(D(data.amount))) throw new ValidationError("Idempotency key was already used for a different payment");
        return prior;
      }
    }
    let billStatus: PurchaseBillStatus | undefined;
    if (data.billId) {
      const bill = await tx.purchaseBill.findUnique({ where: { id: data.billId } });
      if (!bill || bill.organizationId !== ctx.organizationId) throw new NotFoundError("Bill not found");
      if (bill.vendorId !== data.vendorId || bill.outletId !== data.outletId) throw new ValidationError("Bill belongs to a different vendor or outlet");
      if (bill.status === "CANCELLED") throw new ValidationError("Cannot pay a cancelled bill");
      const remaining = D(bill.total).minus(D(bill.paidAmount));
      if (D(data.amount).gt(remaining)) throw new ValidationError(`Payment ${data.amount} exceeds outstanding ${remaining.toString()}`);
      const newPaid = D(bill.paidAmount).plus(data.amount);
      billStatus = newPaid.gte(D(bill.total)) ? "PAID" : "PARTIAL";
      // A further partial payment leaves a PARTIAL bill PARTIAL (not a transition).
      if (billStatus !== bill.status) assertTransition(PURCHASE_BILL_TRANSITIONS, bill.status as PurchaseBillStatus, billStatus, "bill");
      await tx.purchaseBill.update({ where: { organizationId: ctx.organizationId, id: data.billId }, data: { paidAmount: money(newPaid), status: billStatus } });
    }
    // paidAt from the JavaScript clock, not the Prisma engine's @default(now()): vendorAging counts payments with
    // paidAt <= a JavaScript "now", and on Windows the engine clock runs a few ms ahead of it.
    const payment = await tx.vendorPayment.create({
      data: { organizationId: ctx.organizationId, outletId: data.outletId, vendorId: data.vendorId, billId: data.billId, paidAt: new Date(), amount: money(data.amount), method: data.method, reference: data.reference, idempotencyKey: data.idempotencyKey, actorId: actor(ctx) },
    });
    await writeAudit(tx, ctx, { action: "PAYMENT", entityType: "VendorPayment", entityId: payment.id, outletId: data.outletId, after: { amount: data.amount, billStatus } });
    return payment;
  });
}

// ============================================================
// helpers
// ============================================================

function actor(ctx: AccessContext): string | null {
  return ctx.userId === "system" ? null : ctx.userId;
}

/**
 * Vendor in this organization. Purpose "buy" (PO, GRN, a bill without a GRN)
 * needs an ACTIVE vendor: buying from an unapproved, inactive or blacklisted
 * vendor is blocked. Billing goods already received only refuses a vendor that
 * was never approved; paying dues ("pay") is always allowed.
 */
export async function ensureVendor(tx: Tx, ctx: AccessContext, vendorId: string, purpose: "buy" | "bill-received" | "pay" = "pay") {
  const vendor = await tx.vendor.findUnique({ where: { id: vendorId } });
  if (!vendor || vendor.organizationId !== ctx.organizationId) throw new ValidationError("Vendor not found in organization");
  if (purpose === "buy" && vendor.status !== "ACTIVE") {
    throw new ValidationError(vendor.status === "PENDING" ? `Vendor ${vendor.name} is awaiting approval: buying from an unapproved vendor is blocked` : `Vendor ${vendor.name} is ${vendor.status.toLowerCase()}: buying from this vendor is blocked`);
  }
  if (purpose === "bill-received" && vendor.status === "PENDING") throw new ValidationError(`Vendor ${vendor.name} is awaiting approval`);
}

export type VendorDueRow = { vendorId: string; vendorName: string; openBills: number; billed: number; paid: number; due: number; overdue: number };

/**
 * Outstanding dues per vendor (open/partial bills: total - paid), aggregated in
 * the DB and restricted to outlets the caller can see. `overdue` is the part of
 * `due` on bills whose dueDate is before `asOf` (default now).
 */
export async function vendorDues(
  db: PrismaClient,
  ctx: AccessContext,
  filter: { vendorId?: string; outletId?: string; asOf?: Date } = {}
): Promise<VendorDueRow[]> {
  // Only outlets where the actor actually holds finance.view (explicit outlet: 403 if not).
  const outletIds = authorizedOutletIds(ctx, { outletId: filter.outletId }, "finance.view");
  if (!outletIds.length) return [];
  const where = {
    organizationId: ctx.organizationId,
    outletId: { in: outletIds },
    status: { in: ["OPEN", "PARTIAL"] },
    ...(filter.vendorId ? { vendorId: filter.vendorId } : {}),
  };
  const [all, overdue] = await Promise.all([
    // tenant-scope: the where object above carries organizationId
    db.purchaseBill.groupBy({ by: ["vendorId"], where, _sum: { total: true, paidAmount: true }, _count: true }),
    // tenant-scope: the where object above carries organizationId
    db.purchaseBill.groupBy({ by: ["vendorId"], where: { ...where, dueDate: { lt: filter.asOf ?? new Date() } }, _sum: { total: true, paidAmount: true } }),
  ]);
  const overdueMap = new Map(overdue.map((o) => [o.vendorId, D(o._sum.total ?? 0).minus(D(o._sum.paidAmount ?? 0))]));
  const vendors = await db.vendor.findMany({ where: { organizationId: ctx.organizationId, id: { in: all.map((a) => a.vendorId) } }, select: { id: true, name: true } });
  const names = new Map(vendors.map((v) => [v.id, v.name]));
  return all
    .map((a) => {
      const billed = D(a._sum.total ?? 0);
      const paid = D(a._sum.paidAmount ?? 0);
      return {
        vendorId: a.vendorId,
        vendorName: names.get(a.vendorId) ?? a.vendorId,
        openBills: a._count,
        billed: num(money(billed)),
        paid: num(money(paid)),
        due: num(money(billed.minus(paid))),
        overdue: num(money(overdueMap.get(a.vendorId) ?? D(0))),
      };
    })
    .sort((x, y) => y.due - x.due);
}
