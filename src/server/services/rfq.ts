/**
 * Requests for quotation (Phase 4): ask approved suppliers to price what an outlet needs, record their quotations, compare
 * them on landed cost, award each line to a supplier (part quantities allowed), and turn the awards into one DRAFT purchase
 * order per supplier through the normal PO service, so the approval rules, GRNs, bills and payments are exactly those of any
 * other purchase order.
 *
 *   DRAFT -> ISSUED -> QUOTING (first quote recorded) -> AWARDED -> CLOSED (POs raised); CANCELLED from any open state.
 *
 * Rules:
 * - Only ACTIVE suppliers are invited, awarded or ordered from (the Group 1 approval gate, checked again at each step).
 * - Nothing is sent: printing or exporting a request never marks it shared; a person records how it reached the supplier.
 * - Quantities and prices are exact Decimals; every unit a supplier quotes in must convert to the material's base unit
 *   (the organization's conversions), otherwise the quote is refused, never guessed.
 * - Nobody is chosen automatically: the comparison shows the lowest landed cost, the people with purchase.approve decide.
 *   An expired quotation or more than the requested quantity needs an explicit, recorded override by them.
 * - Creation and conversion are idempotent; conversion is one transaction keyed per supplier ("rfq:<id>:<vendor>"), so a
 *   repeat or a double click never raises a second purchase order.
 * - After the award the quotes and awards are frozen; cancelling never deletes a purchase order (cancel those first) or
 *   touches received stock.
 */
import { Prisma, type PrismaClient } from "@prisma/client";
import { z } from "zod";
import { RFQ_TRANSITIONS, RfqShareVia, type RfqStatus } from "@/constants/enums";
import { prisma } from "@/server/db/client";
import { type AccessContext, assertOutletAccess, ConflictError, NotFoundError, ValidationError } from "@/server/db/scope";
import { assertOutletInOrg } from "@/server/db/outletGuard";
import { assertCan } from "@/server/auth/rbac";
import { writeAudit } from "@/server/audit/log";
import { type Client, type Tx, runInTx, assertTransition, lockInTx, nextNumber } from "@/server/services/_workflow";
import { idempotencyKeySchema, requestHashOf } from "@/server/services/idempotency";
import { resolveUnit } from "@/server/services/inventory";
import { createPurchaseOrderInTx, ensureVendor, parsePurchaseOrderInput } from "@/server/services/procurement";
import { D, money, num, qty as roundQty } from "@/domain/money";
import { toCSV } from "@/domain/csv";

type Dec = Prisma.Decimal;
const OPEN: RfqStatus[] = ["DRAFT", "ISSUED", "QUOTING", "AWARDED"];
const rate6 = (v: Dec) => v.toDecimalPlaces(6, Prisma.Decimal.ROUND_HALF_UP);
const actor = (ctx: AccessContext) => (ctx.userId === "system" ? null : ctx.userId);
const fourDp = (v: number) => Math.abs(Math.round(v * 10_000) - v * 10_000) < 1e-6;
const qtyField = z.number().positive().max(1_000_000_000).refine(fourDp, "Quantities can have at most 4 decimal places");
const moneyField = z.number().nonnegative().max(100_000_000).refine((v) => Math.abs(Math.round(v * 100) - v * 100) < 1e-6, "Amounts can have at most 2 decimal places");
const pctField = z.number().min(0, "A percentage cannot be negative").max(100, "A percentage cannot be above 100").refine(fourDp, "Percentages can have at most 4 decimal places");
const text = (max: number) => z.string().trim().max(max).optional();

function requireKey(key: string | undefined) {
  if (!key) throw new ValidationError("An Idempotency-Key header is required");
  const r = idempotencyKeySchema.safeParse(key);
  if (!r.success) throw new ValidationError("Invalid Idempotency-Key");
  return r.data;
}

async function loadRfq(tx: Tx | PrismaClient, ctx: AccessContext, id: string, perm: "purchase.view" | "purchase.create" | "purchase.approve") {
  const rfq = await tx.rfq.findUnique({ where: { id } });
  if (!rfq || rfq.organizationId !== ctx.organizationId) throw new NotFoundError("Request for quotation not found");
  assertOutletAccess(ctx, rfq.outletId);
  assertCan(ctx, perm, rfq.outletId);
  return rfq;
}

/** Serialize changes to one request (PostgreSQL advisory lock; SQLite has one writer) and check the screen's version. */
async function lockRfq(tx: Tx, ctx: AccessContext, id: string, perm: "purchase.create" | "purchase.approve", expectedUpdatedAt?: Date) {
  await lockInTx(tx, `rfq:${id}`);
  const rfq = await loadRfq(tx, ctx, id, perm);
  if (expectedUpdatedAt && rfq.updatedAt.getTime() !== expectedUpdatedAt.getTime()) throw new ConflictError("This request was changed by someone else; reload it and try again");
  return rfq;
}

async function activeVendor(tx: Tx, ctx: AccessContext, vendorId: string) {
  await ensureVendor(tx, ctx, vendorId, "buy");
}

// ============================================================
// Create / edit / invite / issue
// ============================================================

const lineInput = z.object({ materialId: z.string().min(1), qty: qtyField, unitId: z.string().min(1).nullish(), specification: text(500) }).strict();
const headerFields = {
  title: text(160),
  quoteDeadline: z.coerce.date().optional(),
  expectedDelivery: z.coerce.date().optional(),
  deliveryTerms: text(1000),
  requirements: text(2000),
  notes: text(2000),
};
const createSchema = z.object({
  outletId: z.string().min(1),
  /** MANUAL (typed in) or REORDER (from the reorder screen's recommendations). From an indent: createRfqFromIndent. */
  source: z.enum(["MANUAL", "REORDER"]).default("MANUAL"),
  ...headerFields,
  lines: z.array(lineInput).min(1).max(200),
  vendorIds: z.array(z.string().min(1)).max(50).default([]),
}).strict();
export type CreateRfqInput = z.input<typeof createSchema>;

type LineData = { materialId: string; qty: number; unitId?: string | null; specification?: string };

async function writeLines(tx: Tx, ctx: AccessContext, rfqId: string, lines: LineData[]) {
  const seen = new Set<string>();
  let i = 0;
  for (const l of lines) {
    if (seen.has(l.materialId)) throw new ValidationError("A material appears twice; merge the lines");
    seen.add(l.materialId);
    const m = await tx.material.findUnique({ where: { id: l.materialId }, select: { organizationId: true, active: true, name: true } });
    if (!m || m.organizationId !== ctx.organizationId) throw new ValidationError("Material not found");
    if (!m.active) throw new ValidationError(`${m.name} is inactive`);
    const { factor } = await resolveUnit(tx, ctx, l.materialId, l.unitId);
    await tx.rfqLine.create({ data: { organizationId: ctx.organizationId, rfqId, materialId: l.materialId, qty: roundQty(l.qty), unitId: l.unitId ?? null, baseQty: roundQty(D(l.qty).times(factor)), specification: l.specification || null, sortOrder: i++ } });
  }
}

async function invite(tx: Tx, ctx: AccessContext, rfqId: string, vendorIds: string[]) {
  for (const vendorId of [...new Set(vendorIds)]) {
    await activeVendor(tx, ctx, vendorId);
    await tx.rfqSupplier.upsert({ where: { rfqId_vendorId: { rfqId, vendorId } }, create: { organizationId: ctx.organizationId, rfqId, vendorId }, update: {} });
  }
}

function checkDates(d: { quoteDeadline?: Date; expectedDelivery?: Date }, now = new Date()) {
  if (d.quoteDeadline && d.quoteDeadline.getTime() < now.getTime() - 60_000) throw new ValidationError("The quotation deadline is in the past");
  if (d.expectedDelivery && d.quoteDeadline && d.expectedDelivery < d.quoteDeadline) throw new ValidationError("Delivery cannot be expected before the quotation deadline");
}

async function createInTx(tx: Tx, ctx: AccessContext, data: Omit<z.output<typeof createSchema>, "source"> & { source: "MANUAL" | "REORDER" | "INDENT"; indentId?: string }, key: string, hash: string) {
  await assertOutletInOrg(tx, ctx, data.outletId);
  checkDates(data);
  const number = await nextNumber(tx, tx.rfq, { outletId: data.outletId }, "RFQ");
  const rfq = await tx.rfq.create({
    data: {
      organizationId: ctx.organizationId, outletId: data.outletId, number, title: data.title || null, source: data.source, indentId: data.indentId ?? null,
      quoteDeadline: data.quoteDeadline, expectedDelivery: data.expectedDelivery, deliveryTerms: data.deliveryTerms || null, requirements: data.requirements || null, notes: data.notes || null,
      idempotencyKey: key, requestHash: hash, createdById: actor(ctx),
    },
  });
  await writeLines(tx, ctx, rfq.id, data.lines);
  await invite(tx, ctx, rfq.id, data.vendorIds);
  await writeAudit(tx, ctx, { action: "CREATE", entityType: "Rfq", entityId: rfq.id, outletId: data.outletId, after: { number, source: data.source, indentId: data.indentId ?? null, lines: data.lines.length, suppliers: data.vendorIds.length } });
  return rfq;
}

async function idempotent<T>(ctx: AccessContext, key: string, hash: string, run: () => Promise<{ id: string }>, db: Client): Promise<{ rfq: T; replayed: boolean }> {
  const prior = async () => {
    const p = await prisma.rfq.findUnique({ where: { organizationId_idempotencyKey: { organizationId: ctx.organizationId, idempotencyKey: key } } });
    if (!p) return null;
    if (p.requestHash !== hash) throw new ConflictError("Idempotency key was already used for a different request");
    return p;
  };
  const before = await prior();
  if (before) return { rfq: (await getRfq(db as PrismaClient, ctx, before.id)) as T, replayed: true };
  try {
    const made = await run();
    return { rfq: (await getRfq(db as PrismaClient, ctx, made.id)) as T, replayed: false };
  } catch (e) {
    if ((e as { code?: string })?.code === "P2002") {
      const winner = await prior();
      if (winner) return { rfq: (await getRfq(db as PrismaClient, ctx, winner.id)) as T, replayed: true };
    }
    throw e;
  }
}

/** A request typed in (or sent from the reorder screen). Idempotency-Key required: a retry returns the same request. */
export async function createRfq(ctx: AccessContext, input: CreateRfqInput, idempotencyKey: string | undefined, db: Client = prisma) {
  const key = requireKey(idempotencyKey);
  const data = createSchema.parse(input);
  assertOutletAccess(ctx, data.outletId);
  assertCan(ctx, "purchase.create", data.outletId);
  const hash = requestHashOf(ctx, "rfq-create", data);
  return idempotent<RfqDetail>(ctx, key, hash, () => runInTx(db, (tx) => createInTx(tx, ctx, data, key, hash)), db);
}

const fromIndentSchema = z.object({ ...headerFields, vendorIds: z.array(z.string().min(1)).max(50).default([]) }).strict();

/**
 * A request for an APPROVED purchase request (indent): its lines are copied as they are now. One open request per indent.
 * The indent stays APPROVED (its stock is still counted as on its way) until the awards become purchase orders, which
 * close it.
 */
export async function createRfqFromIndent(ctx: AccessContext, indentId: string, input: z.input<typeof fromIndentSchema>, idempotencyKey: string | undefined, db: Client = prisma) {
  const key = requireKey(idempotencyKey);
  const data = fromIndentSchema.parse(input ?? {});
  const indent = await prisma.purchaseIndent.findUnique({ where: { id: indentId }, include: { lines: true } });
  if (!indent || indent.organizationId !== ctx.organizationId) throw new NotFoundError("Purchase request not found");
  assertOutletAccess(ctx, indent.outletId);
  assertCan(ctx, "purchase.create", indent.outletId);
  const hash = requestHashOf(ctx, "rfq-from-indent", { indentId, ...data });
  return idempotent<RfqDetail>(ctx, key, hash, () => runInTx(db, async (tx) => {
    await lockInTx(tx, `indent:${indentId}`);
    const fresh = await tx.purchaseIndent.findUniqueOrThrow({ where: { organizationId: ctx.organizationId, id: indentId }, include: { lines: true } });
    if (fresh.status !== "APPROVED") throw new ValidationError(`Only an approved purchase request can go out for quotation (it is ${fresh.status})`);
    const open = await tx.rfq.findFirst({ where: { organizationId: ctx.organizationId, indentId, status: { in: OPEN } }, select: { number: true } });
    if (open) throw new ValidationError(`Request for quotation ${open.number} is already open for this purchase request`);
    return createInTx(tx, ctx, { ...data, outletId: fresh.outletId, source: "INDENT", indentId, lines: fresh.lines.map((l) => ({ materialId: l.materialId, qty: num(l.qty), unitId: l.unitId })) }, key, hash);
  }), db);
}

const updateSchema = z.object({
  ...headerFields,
  quoteDeadline: z.coerce.date().nullable().optional(),
  expectedDelivery: z.coerce.date().nullable().optional(),
  /** DRAFT only: the full set of lines. */
  lines: z.array(lineInput).min(1).max(200).optional(),
  expectedUpdatedAt: z.coerce.date().optional(),
}).strict();

/** Edit a request. Lines change only while it is a DRAFT (suppliers may have seen them since); the deadline can move until it is awarded. */
export async function updateRfq(ctx: AccessContext, id: string, input: z.input<typeof updateSchema>, db: Client = prisma) {
  const data = updateSchema.parse(input);
  return runInTx(db, async (tx) => {
    const rfq = await lockRfq(tx, ctx, id, "purchase.create", data.expectedUpdatedAt);
    const status = rfq.status as RfqStatus;
    if (!["DRAFT", "ISSUED", "QUOTING"].includes(status)) throw new ValidationError(`A ${status.toLowerCase()} request cannot be changed`);
    if (status !== "DRAFT" && (data.lines || data.title !== undefined || data.requirements !== undefined || data.deliveryTerms !== undefined)) throw new ValidationError("Suppliers may already have this request: only the deadlines and notes can change after it is issued");
    checkDates({ quoteDeadline: data.quoteDeadline ?? undefined, expectedDelivery: data.expectedDelivery ?? undefined });
    if (data.lines) {
      await tx.rfqLine.deleteMany({ where: { organizationId: ctx.organizationId, rfqId: id } });
      await writeLines(tx, ctx, id, data.lines);
    }
    const { lines: _l, expectedUpdatedAt: _e, ...header } = data;
    const updated = await tx.rfq.update({ where: { organizationId: ctx.organizationId, id }, data: { ...Object.fromEntries(Object.entries(header).map(([k, v]) => [k, typeof v === "string" ? v || null : v])) } });
    await writeAudit(tx, ctx, { action: "UPDATE", entityType: "Rfq", entityId: id, outletId: rfq.outletId, after: { ...header, ...(data.lines ? { lines: data.lines.length } : {}) } });
    return updated;
  });
}

/** Ask more (ACTIVE) suppliers, until the award. */
export async function inviteRfqSuppliers(ctx: AccessContext, id: string, input: { vendorIds: string[] }, db: Client = prisma) {
  const { vendorIds } = z.object({ vendorIds: z.array(z.string().min(1)).min(1).max(50) }).strict().parse(input);
  return runInTx(db, async (tx) => {
    const rfq = await lockRfq(tx, ctx, id, "purchase.create");
    if (!["DRAFT", "ISSUED", "QUOTING"].includes(rfq.status)) throw new ValidationError(`Suppliers cannot be added to a ${rfq.status.toLowerCase()} request`);
    await invite(tx, ctx, id, vendorIds);
    await tx.rfq.update({ where: { organizationId: ctx.organizationId, id }, data: { updatedAt: new Date() } });
    await writeAudit(tx, ctx, { action: "UPDATE", entityType: "Rfq", entityId: id, outletId: rfq.outletId, after: { invited: vendorIds } });
    return tx.rfqSupplier.findMany({ where: { organizationId: ctx.organizationId, rfqId: id } });
  });
}

/** Take a supplier off a DRAFT request. */
export async function removeRfqSupplier(ctx: AccessContext, id: string, vendorId: string, db: Client = prisma) {
  return runInTx(db, async (tx) => {
    const rfq = await lockRfq(tx, ctx, id, "purchase.create");
    if (rfq.status !== "DRAFT") throw new ValidationError("Suppliers can only be taken off a draft request");
    await tx.rfqSupplier.deleteMany({ where: { organizationId: ctx.organizationId, rfqId: id, vendorId } });
    await writeAudit(tx, ctx, { action: "UPDATE", entityType: "Rfq", entityId: id, outletId: rfq.outletId, after: { removedSupplier: vendorId } });
    return { removed: vendorId };
  });
}

/** DRAFT -> ISSUED: the request is ready to go to its suppliers (printed / exported and handed over by a person). */
export async function issueRfq(ctx: AccessContext, id: string, input: { expectedUpdatedAt?: string | Date } = {}, db: Client = prisma) {
  const expected = input?.expectedUpdatedAt ? new Date(input.expectedUpdatedAt) : undefined;
  return runInTx(db, async (tx) => {
    const rfq = await lockRfq(tx, ctx, id, "purchase.create", expected);
    assertTransition(RFQ_TRANSITIONS, rfq.status as RfqStatus, "ISSUED", "request for quotation");
    if (!(await tx.rfqLine.count({ where: { organizationId: ctx.organizationId, rfqId: id } }))) throw new ValidationError("Add at least one item before issuing");
    const suppliers = await tx.rfqSupplier.findMany({ where: { organizationId: ctx.organizationId, rfqId: id } });
    if (!suppliers.length) throw new ValidationError("Invite at least one approved supplier before issuing");
    for (const s of suppliers) await activeVendor(tx, ctx, s.vendorId);
    if (rfq.quoteDeadline && rfq.quoteDeadline.getTime() < Date.now()) throw new ValidationError("The quotation deadline has passed; move it before issuing");
    const updated = await tx.rfq.update({ where: { organizationId: ctx.organizationId, id }, data: { status: "ISSUED", issuedAt: new Date(), issuedById: actor(ctx) } });
    await writeAudit(tx, ctx, { action: "UPDATE", entityType: "Rfq", entityId: id, outletId: rfq.outletId, before: { status: rfq.status }, after: { status: "ISSUED", suppliers: suppliers.length } });
    return updated;
  });
}

const shareSchema = z.object({ via: RfqShareVia.zod, note: text(300) }).strict();

/** A person records that (and how) the request reached a supplier. Exporting or printing alone never does this. */
export async function markRfqShared(ctx: AccessContext, id: string, vendorId: string, input: z.input<typeof shareSchema>, db: Client = prisma) {
  const data = shareSchema.parse(input);
  return runInTx(db, async (tx) => {
    const rfq = await lockRfq(tx, ctx, id, "purchase.create");
    if (!["ISSUED", "QUOTING"].includes(rfq.status)) throw new ValidationError("Issue the request before recording that it was shared");
    const s = await tx.rfqSupplier.findUnique({ where: { rfqId_vendorId: { rfqId: id, vendorId } } });
    if (!s) throw new NotFoundError("This supplier was not invited");
    const updated = await tx.rfqSupplier.update({ where: { organizationId: ctx.organizationId, id: s.id }, data: { status: s.status === "INVITED" ? "SHARED" : s.status, sharedAt: new Date(), sharedVia: data.via, sharedNote: data.note || null, sharedById: actor(ctx) } });
    await writeAudit(tx, ctx, { action: "UPDATE", entityType: "Rfq", entityId: id, outletId: rfq.outletId, after: { shared: vendorId, via: data.via } });
    return updated;
  });
}

/** The supplier said it will not quote. */
export async function markRfqDeclined(ctx: AccessContext, id: string, vendorId: string, input: { reason?: string }, db: Client = prisma) {
  const { reason } = z.object({ reason: text(300) }).strict().parse(input ?? {});
  return runInTx(db, async (tx) => {
    const rfq = await lockRfq(tx, ctx, id, "purchase.create");
    if (!["ISSUED", "QUOTING"].includes(rfq.status)) throw new ValidationError(`A ${rfq.status.toLowerCase()} request takes no replies`);
    const s = await tx.rfqSupplier.findUnique({ where: { rfqId_vendorId: { rfqId: id, vendorId } } });
    if (!s) throw new NotFoundError("This supplier was not invited");
    if (await tx.rfqQuote.count({ where: { organizationId: ctx.organizationId, rfqId: id, vendorId } })) throw new ValidationError("This supplier has quoted; its quotation stays on record");
    const updated = await tx.rfqSupplier.update({ where: { organizationId: ctx.organizationId, id: s.id }, data: { status: "DECLINED", declinedReason: reason || null } });
    await writeAudit(tx, ctx, { action: "UPDATE", entityType: "Rfq", entityId: id, outletId: rfq.outletId, after: { declined: vendorId, reason } });
    return updated;
  });
}

// ============================================================
// Quotations
// ============================================================

const quoteSchema = z.object({
  vendorId: z.string().min(1),
  reference: text(80),
  receivedAt: z.coerce.date().optional(),
  validUntil: z.coerce.date().optional(),
  leadTimeDays: z.number().int().min(0).max(365).optional(),
  paymentTerms: text(300),
  deliveryTerms: text(1000),
  freight: moneyField.default(0),
  discount: moneyField.default(0),
  notes: text(2000),
  /** A partial offer is fine: lines the supplier did not quote are simply left out. */
  lines: z.array(z.object({
    rfqLineId: z.string().min(1),
    qty: qtyField,
    unitId: z.string().min(1).nullish(),
    unitPrice: z.number().positive("A price must be above zero").max(100_000_000).refine((v) => Math.abs(Math.round(v * 1e6) - v * 1e6) < 1e-6, "Prices can have at most 6 decimal places"),
    taxPct: pctField.default(0),
    discountPct: pctField.default(0),
    notes: text(300),
  }).strict()).min(1).max(200),
}).strict();
export type RecordQuoteInput = z.input<typeof quoteSchema>;

/**
 * Record (or, before the award, revise) one supplier's quotation. Prices and quantities are kept exactly as quoted in the
 * supplier's unit, with base-unit equivalents for the comparison; a unit that does not convert is refused. The request
 * moves to QUOTING with the first quotation. Idempotency-Key: a retried submission returns the same quotation.
 */
export async function recordRfqQuote(ctx: AccessContext, id: string, input: RecordQuoteInput, idempotencyKey: string | undefined, db: Client = prisma) {
  const key = requireKey(idempotencyKey);
  const data = quoteSchema.parse(input);
  const hash = requestHashOf(ctx, "rfq-quote", { id, ...data });
  const prior = async () => {
    const p = await prisma.rfqQuote.findUnique({ where: { organizationId_idempotencyKey: { organizationId: ctx.organizationId, idempotencyKey: key } }, include: { lines: true } });
    if (p && p.requestHash !== hash) throw new ConflictError("Idempotency key was already used for a different request");
    return p;
  };
  const before = await prior();
  if (before) return { quote: before, replayed: true };
  try {
    const quote = await runInTx(db, async (tx) => {
      const rfq = await lockRfq(tx, ctx, id, "purchase.create");
      if (!["ISSUED", "QUOTING"].includes(rfq.status)) throw new ValidationError(rfq.status === "DRAFT" ? "Issue the request before recording quotations" : `Quotations are closed: the request is ${rfq.status.toLowerCase()}`);
      const invited = await tx.rfqSupplier.findUnique({ where: { rfqId_vendorId: { rfqId: id, vendorId: data.vendorId } } });
      if (!invited) throw new ValidationError("This supplier was not invited to quote; invite it first");
      const vendor = await tx.vendor.findUnique({ where: { id: data.vendorId }, select: { organizationId: true, status: true, name: true } });
      if (!vendor || vendor.organizationId !== ctx.organizationId) throw new ValidationError("Vendor not found in organization");
      if (data.validUntil && data.receivedAt && data.validUntil < data.receivedAt) throw new ValidationError("A quotation cannot expire before it was received");
      const rfqLines = new Map((await tx.rfqLine.findMany({ where: { organizationId: ctx.organizationId, rfqId: id } })).map((l) => [l.id, l]));
      const seen = new Set<string>();
      const lines = [];
      let gross = D(0);
      for (const l of data.lines) {
        const rl = rfqLines.get(l.rfqLineId);
        if (!rl) throw new ValidationError("A quoted line is not on this request");
        if (seen.has(rl.id)) throw new ValidationError("A line is quoted twice; merge it");
        seen.add(rl.id);
        const { factor } = await resolveUnit(tx, ctx, rl.materialId, l.unitId);
        const price = D(l.unitPrice);
        gross = gross.plus(D(l.qty).times(price).times(D(100).minus(l.discountPct)).div(100));
        lines.push({ organizationId: ctx.organizationId, rfqLineId: rl.id, qty: roundQty(l.qty), unitId: l.unitId ?? null, baseQty: roundQty(D(l.qty).times(factor)), unitPrice: rate6(price), baseRate: rate6(price.div(factor)), taxPct: D(l.taxPct), discountPct: D(l.discountPct), notes: l.notes || null });
      }
      if (D(data.discount).gt(gross)) throw new ValidationError("The quotation's discount is larger than the value quoted");
      const existing = await tx.rfqQuote.findUnique({ where: { organizationId: ctx.organizationId, rfqId_vendorId: { rfqId: id, vendorId: data.vendorId } } });
      const header = {
        reference: data.reference || null, receivedAt: data.receivedAt ?? new Date(), validUntil: data.validUntil ?? null, leadTimeDays: data.leadTimeDays ?? null,
        paymentTerms: data.paymentTerms || null, deliveryTerms: data.deliveryTerms || null, freight: money(data.freight), discount: money(data.discount), notes: data.notes || null,
        recordedById: actor(ctx), idempotencyKey: key, requestHash: hash,
      };
      let quoteId: string;
      if (existing) {
        await tx.rfqQuoteLine.deleteMany({ where: { organizationId: ctx.organizationId, quoteId: existing.id } });
        await tx.rfqQuote.update({ where: { organizationId: ctx.organizationId, id: existing.id }, data: { ...header, revision: existing.revision + 1 } });
        quoteId = existing.id;
      } else {
        quoteId = (await tx.rfqQuote.create({ data: { organizationId: ctx.organizationId, rfqId: id, vendorId: data.vendorId, ...header } })).id;
      }
      await tx.rfqQuoteLine.createMany({ data: lines.map((l) => ({ ...l, quoteId })) });
      await tx.rfqSupplier.update({ where: { organizationId: ctx.organizationId, id: invited.id }, data: { status: "RESPONDED", respondedAt: new Date(), declinedReason: null } });
      if (rfq.status === "ISSUED") await tx.rfq.update({ where: { organizationId: ctx.organizationId, id }, data: { status: "QUOTING" } });
      else await tx.rfq.update({ where: { organizationId: ctx.organizationId, id }, data: { updatedAt: new Date() } });
      await writeAudit(tx, ctx, { action: existing ? "UPDATE" : "CREATE", entityType: "RfqQuote", entityId: quoteId, outletId: rfq.outletId, after: { rfqId: id, vendorId: data.vendorId, revision: existing ? existing.revision + 1 : 1, lines: lines.length, freight: data.freight, discount: data.discount, validUntil: data.validUntil ?? null } });
      return tx.rfqQuote.findUniqueOrThrow({ where: { organizationId: ctx.organizationId, id: quoteId }, include: { lines: true } });
    });
    return { quote, replayed: false };
  } catch (e) {
    if ((e as { code?: string })?.code === "P2002") {
      const winner = await prior();
      if (winner) return { quote: winner, replayed: true };
    }
    throw e;
  }
}

// ============================================================
// Reading and comparing
// ============================================================

export type RfqDetail = Awaited<ReturnType<typeof getRfq>>;

export async function getRfq(db: PrismaClient, ctx: AccessContext, id: string) {
  const rfq = await loadRfq(db, ctx, id, "purchase.view");
  const [lines, suppliers, quotes, awards] = await Promise.all([
    db.rfqLine.findMany({ where: { organizationId: ctx.organizationId, rfqId: id }, orderBy: { sortOrder: "asc" } }),
    db.rfqSupplier.findMany({ where: { organizationId: ctx.organizationId, rfqId: id }, orderBy: { createdAt: "asc" } }),
    db.rfqQuote.findMany({ where: { organizationId: ctx.organizationId, rfqId: id }, include: { lines: true }, orderBy: { receivedAt: "asc" } }),
    db.rfqAward.findMany({ where: { organizationId: ctx.organizationId, rfqId: id }, orderBy: { createdAt: "asc" } }),
  ]);
  const vendorIds = [...new Set([...suppliers.map((s) => s.vendorId), ...quotes.map((q) => q.vendorId)])];
  const [vendors, materials, units, pos, indent] = await Promise.all([
    vendorIds.length ? db.vendor.findMany({ where: { organizationId: ctx.organizationId, id: { in: vendorIds } }, select: { id: true, name: true, status: true, phone: true, email: true } }) : [],
    db.material.findMany({ where: { organizationId: ctx.organizationId, id: { in: lines.map((l) => l.materialId) } }, select: { id: true, name: true, sku: true, baseUnitId: true } }),
    db.unit.findMany({ where: { organizationId: ctx.organizationId }, select: { id: true, code: true } }),
    db.purchaseOrder.findMany({ where: { organizationId: ctx.organizationId, rfqId: id }, select: { id: true, number: true, status: true, vendorId: true, total: true } }),
    rfq.indentId ? db.purchaseIndent.findUnique({ where: { organizationId: ctx.organizationId, id: rfq.indentId }, select: { id: true, number: true, status: true } }) : null,
  ]);
  const vendor = new Map(vendors.map((v) => [v.id, v]));
  const material = new Map(materials.map((m) => [m.id, m]));
  const unitCode = new Map(units.map((u) => [u.id, u.code]));
  const unitOf = (unitId: string | null, materialId: string) => unitCode.get(unitId ?? material.get(materialId)?.baseUnitId ?? "") ?? "";
  return {
    ...rfq,
    indent,
    lines: lines.map((l) => ({ ...l, materialName: material.get(l.materialId)?.name ?? "Material", sku: material.get(l.materialId)?.sku ?? "", unit: unitOf(l.unitId, l.materialId), baseUnit: unitOf(null, l.materialId) })),
    suppliers: suppliers.map((s) => ({ ...s, vendorName: vendor.get(s.vendorId)?.name ?? "Vendor", vendorStatus: vendor.get(s.vendorId)?.status ?? "UNKNOWN", phone: vendor.get(s.vendorId)?.phone ?? null, email: vendor.get(s.vendorId)?.email ?? null })),
    quotes: quotes.map((q) => ({ ...q, vendorName: vendor.get(q.vendorId)?.name ?? "Vendor", lines: q.lines.map((ql) => ({ ...ql, unit: unitOf(ql.unitId, lines.find((l) => l.id === ql.rfqLineId)?.materialId ?? "") })) })),
    awards,
    purchaseOrders: pos,
  };
}

export async function listRfqs(db: PrismaClient, ctx: AccessContext, filter: { outletId?: unknown; status?: unknown; take?: unknown; cursor?: unknown }) {
  const f = z.object({ outletId: z.string().min(1), status: z.string().optional(), take: z.coerce.number().int().positive().max(200).optional(), cursor: z.string().optional() }).parse(filter);
  assertOutletAccess(ctx, f.outletId);
  assertCan(ctx, "purchase.view", f.outletId);
  const take = f.take ?? 50;
  const rows = await db.rfq.findMany({
    where: { organizationId: ctx.organizationId, outletId: f.outletId, ...(f.status ? { status: f.status } : {}) },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: take + 1,
    include: { _count: { select: { lines: true, suppliers: true, quotes: true } } },
    ...(f.cursor ? { cursor: { id: f.cursor }, skip: 1 } : {}),
  });
  const items = rows.slice(0, take);
  return { items, nextCursor: rows.length > take ? items[items.length - 1].id : null };
}

export type ComparisonOffer = {
  quoteId: string; quoteLineId: string; vendorId: string; vendorName: string; vendorStatus: string; supplierStatus: string;
  qty: number; unit: string; baseQty: number; unitPrice: number; baseRate: number; discountPct: number; taxPct: number;
  net: number; tax: number; freightShare: number; discountShare: number; landedCost: number; landedPerBaseUnit: number;
  leadTimeDays: number | null; validUntil: string | null; expired: boolean; coversRequired: boolean; lowestLanded: boolean; awardable: boolean; notAwardableBecause: string | null;
};

/**
 * Line by line, every supplier's offer on one basis: the price per base unit after conversion, the line discount, tax, the
 * quotation's freight and discount shared across its lines by value, the landed cost of the quantity offered and per base
 * unit, lead time, validity and how much of the requirement it covers. The lowest landed cost per base unit among offers that
 * could be awarded is marked — nothing is chosen.
 */
export async function compareRfq(db: PrismaClient, ctx: AccessContext, id: string, now = new Date()) {
  const r = await getRfq(db, ctx, id);
  const lines = r.lines.map((line) => {
    const offers: ComparisonOffer[] = [];
    for (const q of r.quotes) {
      const ql = q.lines.find((x) => x.rfqLineId === line.id);
      if (!ql) continue;
      const net = (l: { qty: Dec; unitPrice: Dec; discountPct: Dec }) => D(l.qty).times(l.unitPrice).times(D(100).minus(l.discountPct)).div(100);
      const quoteNet = q.lines.reduce((s, l) => s.plus(net(l)), D(0));
      const lineNet = net(ql);
      const share = quoteNet.gt(0) ? lineNet.div(quoteNet) : D(0);
      const tax = lineNet.times(ql.taxPct).div(100);
      const freightShare = D(q.freight).times(share);
      const discountShare = D(q.discount).times(share);
      const landed = lineNet.plus(tax).plus(freightShare).minus(discountShare);
      const supplier = r.suppliers.find((s) => s.vendorId === q.vendorId);
      const vendorStatus = supplier?.vendorStatus ?? "UNKNOWN";
      const expired = !!q.validUntil && q.validUntil < now;
      const notAwardableBecause = vendorStatus !== "ACTIVE" ? `Supplier is ${vendorStatus.toLowerCase()}` : expired ? "Quotation expired" : null;
      offers.push({
        quoteId: q.id, quoteLineId: ql.id, vendorId: q.vendorId, vendorName: q.vendorName, vendorStatus, supplierStatus: supplier?.status ?? "UNKNOWN",
        qty: num(ql.qty), unit: ql.unit, baseQty: num(ql.baseQty), unitPrice: num(ql.unitPrice), baseRate: num(ql.baseRate), discountPct: num(ql.discountPct), taxPct: num(ql.taxPct),
        net: num(money(lineNet)), tax: num(money(tax)), freightShare: num(money(freightShare)), discountShare: num(money(discountShare)), landedCost: num(money(landed)),
        landedPerBaseUnit: num(rate6(D(ql.baseQty).gt(0) ? landed.div(ql.baseQty) : D(0))),
        leadTimeDays: q.leadTimeDays, validUntil: q.validUntil?.toISOString() ?? null, expired, coversRequired: D(ql.baseQty).gte(line.baseQty), lowestLanded: false,
        awardable: notAwardableBecause === null, notAwardableBecause,
      });
    }
    const candidates = offers.filter((o) => o.awardable);
    const best = candidates.reduce<ComparisonOffer | null>((b, o) => (!b || D(o.landedPerBaseUnit).lt(b.landedPerBaseUnit) ? o : b), null);
    if (best) best.lowestLanded = true;
    offers.sort((a, b) => a.landedPerBaseUnit - b.landedPerBaseUnit || a.vendorName.localeCompare(b.vendorName));
    const awarded = r.awards.filter((a) => a.rfqLineId === line.id);
    return {
      rfqLineId: line.id, materialId: line.materialId, materialName: line.materialName, sku: line.sku, required: num(line.qty), unit: line.unit, requiredBase: num(line.baseQty), baseUnit: line.baseUnit, specification: line.specification,
      offers, awardedBase: num(awarded.reduce((s, a) => s.plus(a.baseQty), D(0))),
    };
  });
  return { rfq: { id: r.id, number: r.number, status: r.status, outletId: r.outletId, updatedAt: r.updatedAt }, lines, quotes: r.quotes.length, suppliers: r.suppliers.length };
}

// ============================================================
// Award, purchase orders, cancel
// ============================================================

const awardSchema = z.object({
  awards: z.array(z.object({
    quoteLineId: z.string().min(1),
    /** In the quote line's unit; omitted = what is still required of the line, up to what was offered. */
    qty: qtyField.optional(),
    reason: text(300),
  }).strict()).min(1).max(400),
  /** Award a quotation past its validity (the supplier confirmed it still stands). Needs a reason. */
  allowExpired: z.boolean().default(false),
  /** Award more than the requested quantity (e.g. a full pack). Needs a reason. */
  allowOverRequest: z.boolean().default(false),
  reason: text(500),
  expectedUpdatedAt: z.coerce.date().optional(),
}).strict();
export type AwardInput = z.input<typeof awardSchema>;

/**
 * The award decision (purchase.approve): which supplier gets how much of each line. Several suppliers may share a line
 * (partial quantities); lines may go to different suppliers. Each award is checked: the quote line belongs to this request,
 * the supplier is ACTIVE now, the quotation is valid (or the expiry override is taken, with a reason), the quantity is at most
 * what the supplier offered, and the line's total at most what was requested (or the over-request override, with a reason).
 * The whole decision is one transaction; two people deciding at once: the second is refused (the request is already awarded).
 */
export async function awardRfq(ctx: AccessContext, id: string, input: AwardInput, db: Client = prisma, now = new Date()) {
  const data = awardSchema.parse(input);
  if ((data.allowExpired || data.allowOverRequest) && !data.reason) throw new ValidationError("Give a reason for the exception you are approving");
  return runInTx(db, async (tx) => {
    const rfq = await lockRfq(tx, ctx, id, "purchase.approve", data.expectedUpdatedAt);
    if (rfq.status === "AWARDED" || rfq.status === "CLOSED") throw new ValidationError("This request has already been awarded");
    assertTransition(RFQ_TRANSITIONS, rfq.status as RfqStatus, "AWARDED", "request for quotation");
    const quoteLines = await tx.rfqQuoteLine.findMany({ where: { organizationId: ctx.organizationId, id: { in: data.awards.map((a) => a.quoteLineId) } }, include: { quote: true, rfqLine: true } });
    const byId = new Map(quoteLines.map((q) => [q.id, q]));
    const perLine = new Map<string, Dec>();
    const seen = new Set<string>();
    const rows = [];
    let expiredTaken = false, overTaken = false;
    for (const a of data.awards) {
      const ql = byId.get(a.quoteLineId);
      if (!ql || ql.quote.rfqId !== id || ql.organizationId !== ctx.organizationId) throw new ValidationError("An award refers to a quotation that is not on this request");
      const k = `${ql.rfqLineId}:${ql.quote.vendorId}`;
      if (seen.has(k)) throw new ValidationError("The same supplier is awarded the same line twice; merge the quantities");
      seen.add(k);
      await activeVendor(tx, ctx, ql.quote.vendorId);
      const expired = !!ql.quote.validUntil && ql.quote.validUntil < now;
      if (expired && !data.allowExpired) throw new ValidationError(`The quotation from this supplier expired on ${ql.quote.validUntil!.toISOString().slice(0, 10)}; confirm it still stands and approve the exception`);
      expiredTaken ||= expired;
      const factor = D(ql.baseQty).div(ql.qty);
      const remainingBase = D(ql.rfqLine.baseQty).minus(perLine.get(ql.rfqLineId) ?? D(0));
      const qty = a.qty !== undefined ? D(a.qty) : Prisma.Decimal.min(D(ql.qty), remainingBase.gt(0) ? remainingBase.div(factor).toDecimalPlaces(4, Prisma.Decimal.ROUND_DOWN) : D(0));
      if (qty.lte(0)) throw new ValidationError("Nothing is left of this line to award");
      if (qty.gt(ql.qty)) throw new ValidationError(`The supplier offered ${num(ql.qty)}; it cannot be awarded more than it offered`);
      const baseQty = roundQty(qty.times(factor));
      const total = (perLine.get(ql.rfqLineId) ?? D(0)).plus(baseQty);
      perLine.set(ql.rfqLineId, total);
      const over = total.gt(ql.rfqLine.baseQty);
      if (over && !data.allowOverRequest) throw new ValidationError(`More than the requested quantity would be awarded for a line (${num(total)} of ${num(ql.rfqLine.baseQty)} base units); approve the exception to order more`);
      overTaken ||= over;
      rows.push({
        organizationId: ctx.organizationId, rfqId: id, rfqLineId: ql.rfqLineId, quoteLineId: ql.id, vendorId: ql.quote.vendorId, qty: roundQty(qty), unitId: ql.unitId, baseQty,
        rate: rate6(D(ql.unitPrice).times(D(100).minus(ql.discountPct)).div(100)), taxPct: ql.taxPct, reason: a.reason || data.reason || null,
        expiredOverride: expired, overRequested: over, approvedById: actor(ctx),
      });
    }
    await tx.rfqAward.createMany({ data: rows });
    const updated = await tx.rfq.update({ where: { organizationId: ctx.organizationId, id }, data: { status: "AWARDED", awardedAt: now, awardedById: actor(ctx) } });
    await writeAudit(tx, ctx, {
      action: "APPROVE", entityType: "Rfq", entityId: id, outletId: rfq.outletId, before: { status: rfq.status },
      after: { status: "AWARDED", awards: rows.map((r) => ({ line: r.rfqLineId, vendorId: r.vendorId, qty: r.qty.toString(), rate: r.rate.toString() })), expiredOverride: expiredTaken, overRequested: overTaken, reason: data.reason ?? null },
    });
    return updated;
  });
}

// ============================================================
// Quotation-level charges on the purchase orders (production hardening, Batch 1.4)
// ============================================================

/**
 * How a quotation's own freight and fixed discount (RfqQuote.freight / discount, rupees, for the whole quotation) reach the
 * purchase order raised from its award:
 *  - NONE       the quotation has neither;
 *  - AS_QUOTED  taken whole — always for a full award (every line at the quantity offered), and for a part award when the
 *               buyer confirms the supplier still applies them whole;
 *  - PRORATED   for a part award, by the share of the quotation's goods value awarded (rounded to the paisa), when the buyer
 *               chooses it;
 *  - UNRESOLVED a part award with no decision: no figure is invented; the PO says the charges must be agreed with the
 *               supplier before the bill is accepted.
 * Purchase orders and supplier bills are priced from their stock lines (goods + line tax); the charges are not stock cost
 * lines, so the PO states them and the expected payable (PO total + freight − discount) in its notes for the person entering
 * the supplier's bill. Freight is taken as the supplier quoted it (RESTORA adds no tax to it). The comparison screen shares
 * the charges across lines by value only to compare landed costs; that estimate is never written to a PO.
 */
export const ChargeBasis = ["AS_QUOTED", "PRORATED", "UNRESOLVED"] as const;
export type ChargeBasis = (typeof ChargeBasis)[number];
export type SupplierCharges = {
  vendorId: string; quoteId: string; reference: string | null; quotedGoods: number; awardedGoods: number; partial: boolean;
  quoteFreight: number; quoteDiscount: number; basis: "NONE" | ChargeBasis; freight: number | null; discount: number | null; needsDecision: boolean;
};

const lineNet = (qty: Dec, price: Dec, discountPct: Dec = D(0)) => D(qty).times(price).times(D(100).minus(discountPct)).div(100);

/** One supplier's charges for its award (pure: the figures come from the quotation and the awards). */
export function allocateQuoteCharges(
  quote: { freight: Dec; discount: Dec },
  quotedGoods: Dec, awardedGoods: Dec, chosen?: ChargeBasis,
): Pick<SupplierCharges, "partial" | "basis" | "freight" | "discount" | "needsDecision"> {
  const partial = awardedGoods.lt(money(quotedGoods));
  if (D(quote.freight).eq(0) && D(quote.discount).eq(0)) return { partial, basis: "NONE", freight: 0, discount: 0, needsDecision: false };
  const basis: ChargeBasis = !partial ? "AS_QUOTED" : chosen ?? "UNRESOLVED";
  if (basis === "AS_QUOTED") return { partial, basis, freight: num(money(quote.freight)), discount: num(money(quote.discount)), needsDecision: false };
  if (basis === "PRORATED") {
    const share = quotedGoods.gt(0) ? awardedGoods.div(quotedGoods) : D(0);
    return { partial, basis, freight: num(money(D(quote.freight).times(share))), discount: num(money(D(quote.discount).times(share))), needsDecision: false };
  }
  return { partial, basis, freight: null, discount: null, needsDecision: true };
}

async function supplierChargesTx(tx: Tx | PrismaClient, organizationId: string, rfqId: string, chosen: Record<string, ChargeBasis> = {}): Promise<SupplierCharges[]> {
  const awards = await tx.rfqAward.findMany({ where: { organizationId, rfqId }, include: { quoteLine: { include: { quote: { include: { lines: true } } } } } });
  const vendors = [...new Set(awards.map((a) => a.vendorId))].sort();
  return vendors.map((vendorId) => {
    const mine = awards.filter((a) => a.vendorId === vendorId);
    const quote = mine[0].quoteLine.quote;
    const quotedGoods = quote.lines.reduce((sum, l) => sum.plus(lineNet(l.qty, l.unitPrice, l.discountPct)), D(0));
    const awardedGoods = money(mine.reduce((sum, a) => sum.plus(D(a.qty).times(a.rate)), D(0)));
    return {
      vendorId, quoteId: quote.id, reference: quote.reference, quotedGoods: num(money(quotedGoods)), awardedGoods: num(awardedGoods),
      quoteFreight: num(money(quote.freight)), quoteDiscount: num(money(quote.discount)),
      ...allocateQuoteCharges(quote, quotedGoods, awardedGoods, chosen[vendorId]),
    };
  });
}

function chargesNote(c: SupplierCharges, poTotal: Dec): string | null {
  const r = (v: number) => `₹${v.toFixed(2)}`;
  const payable = (f: number, d: number) => `Expected payable ${r(num(money(D(poTotal).plus(f).minus(d))))} (PO total ${r(num(money(poTotal)))} + freight ${r(f)} − discount ${r(d)})`;
  const of = c.reference ? `quotation ${c.reference}` : "the quotation";
  switch (c.basis) {
    case "NONE": return null;
    case "AS_QUOTED": return `Charges on ${of} taken as quoted${c.partial ? " (confirmed with the supplier for this part order)" : ""}: freight ${r(c.freight!)}, discount ${r(c.discount!)}. ${payable(c.freight!, c.discount!)}`;
    case "PRORATED": return `Charges on ${of} prorated to the ${r(c.awardedGoods)} of ${r(c.quotedGoods)} awarded: freight ${r(c.freight!)} of ${r(c.quoteFreight)}, discount ${r(c.discount!)} of ${r(c.quoteDiscount)}. ${payable(c.freight!, c.discount!)}`;
    case "UNRESOLVED": return `UNRESOLVED CHARGES: ${of} has freight ${r(c.quoteFreight)} and a discount of ${r(c.quoteDiscount)} for the whole quotation, but only ${r(c.awardedGoods)} of its ${r(c.quotedGoods)} was awarded. Agree the charges with the supplier before accepting the bill`;
  }
}

/** What converting will raise: per supplier, the goods awarded and how the quotation's charges will be treated. */
export async function previewRfqConversion(db: PrismaClient, ctx: AccessContext, id: string) {
  const rfq = await loadRfq(db, ctx, id, "purchase.view");
  const charges = await supplierChargesTx(db, ctx.organizationId, id);
  const names = new Map((await db.vendor.findMany({ where: { id: { in: charges.map((c) => c.vendorId) }, organizationId: ctx.organizationId }, select: { id: true, name: true } })).map((v) => [v.id, v.name]));
  return { status: rfq.status, suppliers: charges.map((c) => ({ ...c, vendorName: names.get(c.vendorId) ?? c.vendorId })) };
}

/** The PO total the PO service will compute for these awards: procurement.ts poTotals (goods + line tax, rounded once). */
function poTotalOf(awards: Array<{ qty: Dec; rate: Dec; taxPct: Dec }>): Dec {
  let subtotal = D(0), tax = D(0);
  for (const a of awards) {
    const net = D(a.qty).times(a.rate);
    subtotal = subtotal.plus(net);
    tax = tax.plus(net.times(D(a.taxPct).div(100)));
  }
  return money(subtotal.plus(tax));
}

const convertSchema = z.object({ charges: z.record(z.string().min(1), z.enum(ChargeBasis)).optional() }).strict();

/**
 * AWARDED -> CLOSED: one DRAFT purchase order per awarded supplier, through the normal PO service (vendor gate, unit check,
 * numbering, audit), all in one transaction. Each PO carries the key "rfq:<id>:<vendor>", so repeating the conversion (a
 * retry, a double click, two people at once) returns the same purchase orders and never raises another. Quote-level freight
 * and discount follow allocateQuoteCharges (`input.charges` = the buyer's decision per supplier for a part award) and are
 * written on the PO's notes and its audit row. A request made from a purchase request closes it; if that purchase request
 * was cancelled or ordered meanwhile, nothing is raised.
 */
export async function convertRfqToPurchaseOrders(ctx: AccessContext, id: string, input: z.input<typeof convertSchema> = {}, db: Client = prisma) {
  const { charges: chosen = {} } = convertSchema.parse(input ?? {});
  const replay = async () => {
    const r = await prisma.rfq.findUnique({ where: { organizationId: ctx.organizationId, id } });
    if (!r || r.status !== "CLOSED") return null;
    return { purchaseOrders: await prisma.purchaseOrder.findMany({ where: { organizationId: ctx.organizationId, rfqId: id }, include: { lines: true }, orderBy: { number: "asc" } }), replayed: true };
  };
  {
    const r = await loadRfq(prisma, ctx, id, "purchase.create");
    if (r.status === "CLOSED") return (await replay())!;
  }
  try {
    return await runInTx(db, async (tx) => {
      const rfq = await lockRfq(tx, ctx, id, "purchase.create");
      if (rfq.status === "CLOSED") return { purchaseOrders: await tx.purchaseOrder.findMany({ where: { organizationId: ctx.organizationId, rfqId: id }, include: { lines: true }, orderBy: { number: "asc" } }), replayed: true };
      if (rfq.status !== "AWARDED") throw new ValidationError(`Only an awarded request becomes purchase orders (it is ${rfq.status.toLowerCase()})`);
      if (rfq.indentId) {
        const indent = await tx.purchaseIndent.findUnique({ where: { organizationId: ctx.organizationId, id: rfq.indentId } });
        if (!indent || indent.status !== "APPROVED") throw new ValidationError(`Purchase request ${indent?.number ?? ""} is ${indent?.status.toLowerCase() ?? "gone"} since this request was made; check it was not ordered elsewhere before ordering again`);
      }
      const awards = await tx.rfqAward.findMany({ where: { organizationId: ctx.organizationId, rfqId: id }, include: { quoteLine: { include: { quote: true } }, rfqLine: true } });
      if (!awards.length) throw new ValidationError("Nothing was awarded");
      const vendors = [...new Set(awards.map((a) => a.vendorId))].sort();
      const unknown = Object.keys(chosen).filter((v) => !vendors.includes(v));
      if (unknown.length) throw new ValidationError("A charge decision names a supplier that was not awarded");
      const charges = new Map((await supplierChargesTx(tx, ctx.organizationId, id, chosen)).map((c) => [c.vendorId, c]));
      const created = [];
      for (const vendorId of vendors) {
        const mine = awards.filter((a) => a.vendorId === vendorId);
        const quote = mine[0].quoteLine.quote;
        const charge = charges.get(vendorId)!;
        const poTotal = poTotalOf(mine);
        const expectedDate = quote.leadTimeDays !== null ? new Date(Date.now() + quote.leadTimeDays * 86_400_000) : rfq.expectedDelivery ?? undefined;
        const po = await createPurchaseOrderInTx(
          tx, ctx,
          parsePurchaseOrderInput({
            outletId: rfq.outletId, vendorId, expectedDate,
            notes: [`From ${rfq.number}${quote.reference ? `, quotation ${quote.reference}` : ""}`, chargesNote(charge, poTotal), quote.paymentTerms ? `Payment: ${quote.paymentTerms}` : null].filter(Boolean).join(". "),
            lines: mine.map((a) => ({ materialId: a.rfqLine.materialId, qty: num(a.qty), rate: num(a.rate), taxPct: num(a.taxPct), unitId: a.unitId ?? undefined })),
          }),
          { idempotencyKey: `rfq:${id}:${vendorId}`, source: "RFQ", audit: { source: "RFQ", rfqId: id, rfqNumber: rfq.number, awards: mine.map((a) => a.id), charges: { basis: charge.basis, partial: charge.partial, freight: charge.freight, discount: charge.discount, quotedGoods: charge.quotedGoods, awardedGoods: charge.awardedGoods } } },
        );
        await tx.purchaseOrder.update({ where: { organizationId: ctx.organizationId, id: po.id }, data: { rfqId: id } });
        await tx.rfqAward.updateMany({ where: { organizationId: ctx.organizationId, id: { in: mine.map((a) => a.id) } }, data: { poId: po.id } });
        created.push(po.id);
      }
      if (rfq.indentId) {
        await tx.purchaseIndent.update({ where: { organizationId: ctx.organizationId, id: rfq.indentId }, data: { status: "CLOSED" } });
        await writeAudit(tx, ctx, { action: "UPDATE", entityType: "PurchaseIndent", entityId: rfq.indentId, outletId: rfq.outletId, before: { status: "APPROVED" }, after: { status: "CLOSED", rfqId: id } });
      }
      await tx.rfq.update({ where: { organizationId: ctx.organizationId, id }, data: { status: "CLOSED", closedAt: new Date() } });
      await writeAudit(tx, ctx, { action: "UPDATE", entityType: "Rfq", entityId: id, outletId: rfq.outletId, before: { status: "AWARDED" }, after: { status: "CLOSED", purchaseOrders: created } });
      return { purchaseOrders: await tx.purchaseOrder.findMany({ where: { organizationId: ctx.organizationId, id: { in: created } }, include: { lines: true }, orderBy: { number: "asc" } }), replayed: false };
    });
  } catch (e) {
    // Two people converting at once: the loser hits the per-supplier PO key; it answers with the winner's orders.
    if ((e as { code?: string })?.code === "P2002") {
      const winner = await replay();
      if (winner) return winner;
    }
    throw e;
  }
}

/**
 * Cancel a request. Before the award: purchase.create. After it: purchase.approve, and only while none of its purchase orders
 * is still alive (cancel those first: received stock and bills are never undone from here). Nothing is deleted.
 */
export async function cancelRfq(ctx: AccessContext, id: string, input: { reason?: string; expectedUpdatedAt?: string | Date } = {}, db: Client = prisma) {
  const data = z.object({ reason: z.string().trim().min(3, "Give a reason").max(300), expectedUpdatedAt: z.coerce.date().optional() }).strict().parse(input ?? {});
  return runInTx(db, async (tx) => {
    const pre = await loadRfq(tx, ctx, id, "purchase.create");
    const rfq = await lockRfq(tx, ctx, id, pre.status === "AWARDED" ? "purchase.approve" : "purchase.create", data.expectedUpdatedAt);
    assertTransition(RFQ_TRANSITIONS, rfq.status as RfqStatus, "CANCELLED", "request for quotation");
    const live = await tx.purchaseOrder.findMany({ where: { organizationId: ctx.organizationId, rfqId: id, status: { not: "CANCELLED" } }, select: { number: true } });
    if (live.length) throw new ValidationError(`Purchase orders ${live.map((p) => p.number).join(", ")} came from this request; cancel or close them first`);
    const updated = await tx.rfq.update({ where: { organizationId: ctx.organizationId, id }, data: { status: "CANCELLED", cancelledAt: new Date(), cancelReason: data.reason } });
    await writeAudit(tx, ctx, { action: "VOID", entityType: "Rfq", entityId: id, outletId: rfq.outletId, before: { status: rfq.status }, after: { status: "CANCELLED", reason: data.reason } });
    return updated;
  });
}

// ============================================================
// Export for a supplier (a file a person hands over; nothing is sent)
// ============================================================

/** The request as CSV (one row per line), optionally addressed to one invited supplier. Audited; marks nothing as shared. */
export async function exportRfqCsv(db: PrismaClient, ctx: AccessContext, id: string, vendorId?: string) {
  const r = await getRfq(db, ctx, id);
  if (r.status === "DRAFT" || r.status === "CANCELLED") throw new ValidationError(r.status === "DRAFT" ? "Issue the request before exporting it for suppliers" : "This request was cancelled");
  const supplier = vendorId ? r.suppliers.find((s) => s.vendorId === vendorId) : undefined;
  if (vendorId && !supplier) throw new NotFoundError("This supplier was not invited");
  const rows = r.lines.map((l) => ({ l }));
  const csv = toCSV(rows, [
    { header: "Request", value: () => r.number },
    { header: "Supplier", value: () => supplier?.vendorName ?? "" },
    { header: "Item", value: ({ l }) => l.materialName },
    { header: "Code", value: ({ l }) => l.sku },
    { header: "Quantity", value: ({ l }) => num(l.qty) },
    { header: "Unit", value: ({ l }) => l.unit },
    { header: "Specification", value: ({ l }) => [l.specification, r.requirements].filter(Boolean).join(" · ") },
    { header: "Quote by", value: () => r.quoteDeadline?.toISOString().slice(0, 10) ?? "" },
    { header: "Delivery needed", value: () => r.expectedDelivery?.toISOString().slice(0, 10) ?? "" },
    { header: "Delivery terms", value: () => r.deliveryTerms ?? "" },
    { header: "Your unit price", value: () => "" },
    { header: "Tax %", value: () => "" },
  ], { bom: true });
  await runInTx(prisma, (tx) => writeAudit(tx, ctx, { action: "EXPORT", entityType: "Rfq", entityId: id, outletId: r.outletId, after: { vendorId: vendorId ?? null, lines: rows.length } }));
  return { csv, filename: `${r.number}${supplier ? `-${supplier.vendorName.replace(/[^\w-]+/g, "_").slice(0, 40)}` : ""}.csv` };
}
