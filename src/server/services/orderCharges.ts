/**
 * Service, packaging and delivery charges (owner 2026-12-01; CA pack G2).
 *
 * An outlet sets up to one charge of each kind (OutletCharge): a percentage of the dishes' value after discounts, or a
 * fixed amount per bill, with its own GST rate and SAC. On a bill a charge is an ordinary priced line (OrderItem kind
 * CHARGE), so the bill, the tax invoice, the GST exports and credit notes carry it with no special case; it never goes
 * to the kitchen, never uses stock and is not a dish in item reports.
 *
 * Rules:
 *  - Service charge is never added by default: only when the cashier adds it because the guest agreed (CCPA guidelines,
 *    July 2022, upheld by the Delhi High Court on 28 March 2025). The guest may have it taken off again.
 *  - Packaging and delivery charges are added to bills of the order types the outlet chose when it marks them
 *    automatic; the cashier can take one off a bill. Bills placed by guests themselves (QR, online) get no automatic
 *    charge: the guest's cart never showed one. Bills invoiced by an aggregator get none at all.
 *  - The lines follow the bill: recomputeTotals (services/orders.ts) re-prices them whenever the dishes or the discount
 *    change, while the bill is open. A paid bill is never re-priced.
 *  - The order discount is shared by the dishes only (orders.calculateOrderTotals), never by a charge.
 *  - GST rate and SAC are the owner's: 5% and 996331 by default, until the CA confirms the treatment.
 */
import type { Prisma, PrismaClient } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/server/db/client";
import { type AccessContext, NotFoundError, ValidationError, assertOutletAccess } from "@/server/db/scope";
import { assertCan } from "@/server/auth/rbac";
import { writeAudit } from "@/server/audit/log";
import { type Client, type Tx, runInTx } from "@/server/services/_workflow";
import { D, money } from "@/domain/money";
import { DEFAULT_RESTAURANT_SAC } from "@/domain/gst";

export const CHARGE_KINDS = ["SERVICE", "PACKAGING", "DELIVERY"] as const;
export type ChargeKind = (typeof CHARGE_KINDS)[number];
/** Order types an outlet chooses for a charge. */
export const CHARGE_CHANNELS = ["DINE_IN", "TAKEAWAY", "DELIVERY"] as const;
export type ChargeChannel = (typeof CHARGE_CHANNELS)[number];

/** Sources whose bill and invoice belong to the platform that took the order. */
const PLATFORM_SOURCES = new Set(["PETPOOJA", "ZOMATO", "SWIGGY"]);
/** Sources where the guest built the cart themselves: nothing is added that their cart did not show. */
const GUEST_SOURCES = new Set(["QR", "ONLINE"]);

export const CHARGE_LABELS: Record<ChargeKind, string> = { SERVICE: "Service charge", PACKAGING: "Packaging charge", DELIVERY: "Delivery charge" };

/** The order type a charge setting speaks of. QR orders are eaten at the table; online and aggregator orders leave. */
export function chargeChannelOf(channel: string): ChargeChannel | null {
  if (channel === "DINE_IN" || channel === "QR") return "DINE_IN";
  if (channel === "TAKEAWAY") return "TAKEAWAY";
  if (channel === "DELIVERY" || channel === "ONLINE") return "DELIVERY";
  return null;
}

export type ChargeRule = { kind: string; label: string; mode: string; value: Prisma.Decimal.Value; taxPct: Prisma.Decimal.Value; hsnSac: string | null; channels: string; auto: boolean; active: boolean };
export type ChargeChoices = Partial<Record<ChargeKind, boolean>>;

export function parseChoices(raw: string | null | undefined): ChargeChoices {
  if (!raw) return {};
  try {
    const v = JSON.parse(raw) as Record<string, unknown>;
    const out: ChargeChoices = {};
    for (const k of CHARGE_KINDS) if (typeof v[k] === "boolean") out[k] = v[k] as boolean;
    return out;
  } catch {
    return {};
  }
}

const channelsOf = (r: Pick<ChargeRule, "channels">) => r.channels.split(",").map((c) => c.trim()).filter(Boolean);

/** Whether this charge may be on this bill at all (the outlet's setting for its order type). */
export function chargeApplies(rule: ChargeRule, order: { channel: string; source: string }): boolean {
  if (!rule.active || PLATFORM_SOURCES.has(order.source)) return false;
  const ch = chargeChannelOf(order.channel);
  return ch !== null && channelsOf(rule).includes(ch);
}

/** Whether the charge is on: the till's choice, else the default (automatic charges on staff bills; service never). */
export function chargeIsOn(rule: ChargeRule, order: { channel: string; source: string }, choices: ChargeChoices): boolean {
  if (!chargeApplies(rule, order)) return false;
  const kind = rule.kind as ChargeKind;
  if (choices[kind] !== undefined) return choices[kind] === true;
  if (kind === "SERVICE") return false;
  return rule.auto && !GUEST_SOURCES.has(order.source);
}

/** The charge's amount on dishes worth `base` (after discounts, before tax). A bill with no dishes carries no charge. */
export function chargeAmount(rule: Pick<ChargeRule, "mode" | "value">, base: Prisma.Decimal.Value): Prisma.Decimal {
  const b = D(base);
  if (!b.gt(0)) return D(0);
  return rule.mode === "PERCENT" ? money(b.times(D(rule.value)).div(100)) : money(D(rule.value));
}

/** The charge lines a bill should carry now: kind, label, amount, tax. Pure. */
export function plannedChargeLines(rules: ChargeRule[], order: { channel: string; source: string; chargeChoices: string | null }, dishesAfterDiscount: Prisma.Decimal.Value) {
  const choices = parseChoices(order.chargeChoices);
  return rules
    .filter((r) => chargeIsOn(r, order, choices))
    .map((r) => ({ kind: r.kind as ChargeKind, name: r.label, amount: chargeAmount(r, dishesAfterDiscount), taxPct: D(r.taxPct), hsnSac: r.hsnSac || DEFAULT_RESTAURANT_SAC }))
    .filter((l) => l.amount.gt(0));
}

/**
 * Bring an open bill's charge lines in line with its dishes and the till's choices (inside recomputeTotals). Returns
 * whether any line changed. `dishesAfterDiscount` = Σ dish line nets − the order discount.
 */
export async function syncChargeLinesTx(
  tx: Tx,
  order: { id: string; organizationId: string; outletId: string; channel: string; source: string; chargeChoices: string | null; items: Array<{ id: string; kind: string; chargeKind: string | null; name: string; unitPrice: Prisma.Decimal.Value; taxPct: Prisma.Decimal.Value; hsnSac: string | null; qty: Prisma.Decimal.Value }> },
  dishesAfterDiscount: Prisma.Decimal.Value,
): Promise<boolean> {
  const existing = order.items.filter((i) => i.kind === "CHARGE");
  const rules = PLATFORM_SOURCES.has(order.source) ? [] : await tx.outletCharge.findMany({ where: { outletId: order.outletId, organizationId: order.organizationId, active: true } });
  if (rules.length === 0 && existing.length === 0) return false;
  const planned = plannedChargeLines(rules, order, dishesAfterDiscount);
  let changed = false;
  const kept = new Set<string>();
  for (const line of existing) {
    const want = planned.find((p) => p.kind === line.chargeKind);
    // One line per kind: a merged bill brings its own charge lines, which give way to this bill's.
    if (!want || kept.has(want.kind)) {
      await tx.orderItem.deleteMany({ where: { id: line.id, organizationId: order.organizationId } });
      changed = true;
    } else if (!D(line.unitPrice).eq(want.amount) || !D(line.taxPct).eq(want.taxPct) || line.name !== want.name || line.hsnSac !== want.hsnSac || !D(line.qty).eq(1)) {
      await tx.orderItem.updateMany({ where: { id: line.id, organizationId: order.organizationId }, data: { name: want.name, qty: 1, unitPrice: want.amount, taxPct: want.taxPct, hsnSac: want.hsnSac, lineTotal: want.amount } });
      changed = true;
    }
    if (want) kept.add(want.kind);
  }
  for (const want of planned) {
    if (existing.some((l) => l.chargeKind === want.kind)) continue;
    await tx.orderItem.create({
      data: {
        organizationId: order.organizationId, outletId: order.outletId, orderId: order.id, name: want.name, qty: 1, unitPrice: want.amount,
        taxPct: want.taxPct, hsnSac: want.hsnSac, lineTotal: want.amount, kind: "CHARGE", chargeKind: want.kind, station: "NONE",
      },
    });
    changed = true;
  }
  return changed;
}

// ---------------------------------------------------------------- the outlet's settings

const ruleSchema = z.object({
  kind: z.enum(CHARGE_KINDS),
  label: z.string().trim().min(1).max(40).optional(),
  mode: z.enum(["PERCENT", "FIXED"]),
  value: z.coerce.number().positive().max(100000),
  taxPct: z.coerce.number().min(0).max(28).default(5),
  hsnSac: z.string().trim().regex(/^\d{4,8}$/, "SAC / HSN is 4 to 8 digits").optional().or(z.literal("")),
  channels: z.array(z.enum(CHARGE_CHANNELS)).min(1, "Choose at least one order type"),
  auto: z.boolean().default(false),
  active: z.boolean().default(true),
});
export type ChargeRuleInput = z.input<typeof ruleSchema>;

/** The outlet's charges, for its settings and for the till (which offers the ones that apply). */
export async function listOutletCharges(db: PrismaClient | Tx, ctx: AccessContext, outletId: string) {
  assertOutletAccess(ctx, outletId);
  const rows = await db.outletCharge.findMany({ where: { organizationId: ctx.organizationId, outletId }, orderBy: { kind: "asc" } });
  return rows.map((r) => ({ id: r.id, kind: r.kind as ChargeKind, label: r.label, mode: r.mode as "PERCENT" | "FIXED", value: money(D(r.value)).toFixed(2), taxPct: D(r.taxPct).toString(), hsnSac: r.hsnSac, channels: channelsOf(r), auto: r.auto, active: r.active }));
}

/**
 * Set one kind of charge for an outlet (Owner / Admin: it changes what every bill and invoice carries). A percentage is
 * at most 25; service charge is never automatic. Applies to bills priced from now on; paid bills keep theirs.
 */
export async function saveOutletCharge(ctx: AccessContext, outletId: string, input: ChargeRuleInput, db: Client = prisma) {
  const d = ruleSchema.parse(input);
  assertOutletAccess(ctx, outletId);
  assertCan(ctx, "outlet.structure", outletId);
  if (d.mode === "PERCENT" && d.value > 25) throw new ValidationError("A percentage charge can be at most 25%");
  if (d.kind === "SERVICE" && d.auto) throw new ValidationError("Service charge cannot be added automatically: the cashier adds it only when the guest agrees");
  return runInTx(db, async (tx) => {
    const outlet = await tx.outlet.findFirst({ where: { id: outletId, organizationId: ctx.organizationId }, select: { id: true } });
    if (!outlet) throw new NotFoundError("Outlet not found");
    // tenant-scope: the outlet was checked to belong to the caller's organization just above
    const before = await tx.outletCharge.findUnique({ where: { outletId_kind: { outletId, kind: d.kind } } });
    const data = { label: d.label || CHARGE_LABELS[d.kind], mode: d.mode, value: d.value, taxPct: d.taxPct, hsnSac: d.hsnSac || null, channels: d.channels.join(","), auto: d.auto, active: d.active, updatedById: ctx.userId === "system" ? null : ctx.userId };
    // tenant-scope: the outlet was checked to belong to the caller's organization just above
    const row = await tx.outletCharge.upsert({ where: { outletId_kind: { outletId, kind: d.kind } }, create: { organizationId: ctx.organizationId, outletId, kind: d.kind, ...data }, update: data });
    await writeAudit(tx, ctx, {
      action: before ? "UPDATE" : "CREATE", entityType: "OutletCharge", entityId: row.id, outletId,
      before: before ? { label: before.label, mode: before.mode, value: before.value.toString(), taxPct: before.taxPct.toString(), channels: before.channels, auto: before.auto, active: before.active } : undefined,
      after: { kind: d.kind, label: data.label, mode: d.mode, value: d.value, taxPct: d.taxPct, channels: data.channels, auto: d.auto, active: d.active },
    });
    return row;
  });
}

// ---------------------------------------------------------------- the till

const choiceSchema = z.object({ kind: z.enum(CHARGE_KINDS), on: z.boolean() }).strict();

/**
 * The cashier adds or takes off one charge on an open bill (service charge: only on the guest's word). Re-prices the
 * bill and records who did it. Refused on a paid or cancelled bill, and for a charge the outlet does not offer on this
 * order type.
 */
export async function setOrderCharge(ctx: AccessContext, orderId: string, input: z.input<typeof choiceSchema>, db: Client = prisma) {
  const { kind, on } = choiceSchema.parse(input);
  const { recomputeTotals } = await import("@/server/services/orders");
  return runInTx(db, async (tx) => {
    const order = await tx.order.findUnique({ where: { id: orderId } });
    if (!order || order.organizationId !== ctx.organizationId) throw new NotFoundError("Order not found");
    assertOutletAccess(ctx, order.outletId);
    assertCan(ctx, "order.modify", order.outletId);
    if (["PAID", "CANCELLED", "REFUNDED"].includes(order.status)) throw new ValidationError("This bill is closed: its charges cannot change");
    const rule = await tx.outletCharge.findFirst({ where: { organizationId: ctx.organizationId, outletId: order.outletId, kind } });
    if (!rule || !chargeApplies(rule, order)) throw new ValidationError(`${CHARGE_LABELS[kind]} is not offered on this kind of order`);
    const choices = parseChoices(order.chargeChoices);
    const was = chargeIsOn(rule, order, choices);
    choices[kind] = on;
    // tenant-scope: the order was loaded and checked against the caller's organization above
    await tx.order.update({ where: { id: orderId }, data: { chargeChoices: JSON.stringify(choices) } });
    const updated = await recomputeTotals(tx, orderId);
    if (was !== on) await writeAudit(tx, ctx, { action: "UPDATE", entityType: "Order", entityId: orderId, outletId: order.outletId, before: { [kind]: was }, after: { [kind]: on, total: updated.total.toString() } });
    return updated;
  }, { lockKey: `order:${orderId}` });
}
