/**
 * Staff discount limits (production hardening, Batch 1.3).
 *
 * The limits are the Owner's to set (DiscountPolicy, one row per organization) and are NOT enforced until the Owner
 * turns them on: with no row, or `enforced` off, any holder of order.discount may discount up to the bill, as before.
 * The proposed limits (cashier 5 %, manager 20 %, admin / area manager 100 %) are only the starting values shown.
 *
 * When enforced, a bill's staff discount is measured as a whole, so it cannot be split into steps or moved around:
 *   value before discounts = Σ qty × (unit price + add-ons)            (every line on the bill)
 *   staff discount         = Σ line discounts + order discount − the applied coupon's amount (a configured promotion)
 *   percentage             = staff discount / value before discounts × 100, exact decimals
 * After any change that can raise it (order discount, line discount, quantity, removing a line), the percentage may
 * not end above the highest limit of the roles the person holds at that outlet — unless it did not go up (a
 * manager's 15 % discount stays when a cashier adds an item). A larger discount is applied by someone whose limit
 * covers it: that person's name and limit are on the audit row. Owners are never limited.
 *
 * Split bills share the order discount by value and move line discounts with their lines, so the total discount never
 * grows; merges refuse a discounted bill (orderOps.ts).
 */
import type { Prisma, PrismaClient } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/server/db/client";
import { type AccessContext, ForbiddenError } from "@/server/db/scope";
import { assertCan, can } from "@/server/auth/rbac";
import { writeAudit } from "@/server/audit/log";
import { runInTx } from "@/server/services/_workflow";
import { D, dMul, num } from "@/domain/money";

type Tx = Prisma.TransactionClient;

export const PROPOSED_DISCOUNT_LIMITS = { cashierMaxPct: 5, managerMaxPct: 20, adminMaxPct: 100 } as const;

export type DiscountPolicyView = { enforced: boolean; cashierMaxPct: number; managerMaxPct: number; adminMaxPct: number; updatedAt: Date | null; updatedById: string | null };

async function readPolicy(db: PrismaClient | Tx, organizationId: string): Promise<DiscountPolicyView> {
  const row = await db.discountPolicy.findUnique({ where: { organizationId } });
  if (!row) return { enforced: false, ...PROPOSED_DISCOUNT_LIMITS, updatedAt: null, updatedById: null };
  return { enforced: row.enforced, cashierMaxPct: num(row.cashierMaxPct), managerMaxPct: num(row.managerMaxPct), adminMaxPct: num(row.adminMaxPct), updatedAt: row.updatedAt, updatedById: row.updatedById };
}

/** The policy, and the caller's own limit at an outlet (null = no limit). Anyone who may discount or run the org may read it. */
export async function getDiscountPolicy(ctx: AccessContext, input: { outletId?: unknown } = {}, db: PrismaClient = prisma) {
  const outletId = z.string().min(1).optional().parse(input.outletId);
  if (!can(ctx, "org.manage") && !can(ctx, "order.discount", outletId)) assertCan(ctx, "order.discount", outletId);
  const policy = await readPolicy(db, ctx.organizationId);
  return { ...policy, myLimitPct: policy.enforced ? discountLimitPct(ctx, outletId, policy) : null };
}

const pct = z.number().min(0, "A limit cannot be negative").max(100, "A limit is at most 100%");
const policySchema = z.object({ enforced: z.boolean(), cashierMaxPct: pct, managerMaxPct: pct, adminMaxPct: pct }).strict()
  .refine((p) => p.cashierMaxPct <= p.managerMaxPct && p.managerMaxPct <= p.adminMaxPct, "Limits must not fall with seniority: cashier ≤ manager ≤ admin");

/** Owner only (org.manage); audited with before / after. */
export async function updateDiscountPolicy(ctx: AccessContext, input: z.input<typeof policySchema>, db: PrismaClient = prisma) {
  const data = policySchema.parse(input);
  assertCan(ctx, "org.manage");
  return runInTx(db, async (tx) => {
    const before = await readPolicy(tx, ctx.organizationId);
    const updatedById = ctx.userId === "system" ? null : ctx.userId;
    await tx.discountPolicy.upsert({ where: { organizationId: ctx.organizationId }, create: { organizationId: ctx.organizationId, ...data, updatedById }, update: { ...data, updatedById } });
    await writeAudit(tx, ctx, { action: "UPDATE", entityType: "DiscountPolicy", entityId: ctx.organizationId, before: { enforced: before.enforced, cashierMaxPct: before.cashierMaxPct, managerMaxPct: before.managerMaxPct, adminMaxPct: before.adminMaxPct }, after: data });
    return readPolicy(tx, ctx.organizationId);
  });
}

/** The highest limit among the roles the person holds at the outlet that may discount; null = not limited. */
export function discountLimitPct(ctx: AccessContext, outletId: string | undefined, policy: Pick<DiscountPolicyView, "cashierMaxPct" | "managerMaxPct" | "adminMaxPct">): number | null {
  if (ctx.isSuperAdmin) return null;
  const roles = !outletId || ctx.isOrgWide ? ctx.roles : [...ctx.orgRoles, ...(ctx.outletRoles[outletId] ?? [])];
  let best: number | undefined;
  for (const role of roles) {
    if (role === "OWNER" || role === "SUPER_ADMIN") return null;
    const limit = role === "ADMIN" || role === "AREA_MANAGER" ? policy.adminMaxPct : role === "MANAGER" ? policy.managerMaxPct : role === "CASHIER" ? policy.cashierMaxPct : undefined;
    if (limit !== undefined) best = Math.max(best ?? 0, limit);
  }
  if (best === undefined) return 0; // holds order.discount through no limited role: nothing above zero
  return best >= 100 ? null : best;
}

/** A bill's staff discount and its percentage of the value before discounts (exact decimals). */
export async function staffDiscountTx(tx: Tx, orderId: string) {
  const order = await tx.order.findUniqueOrThrow({ where: { id: orderId }, select: { discount: true, items: { select: { qty: true, unitPrice: true, discount: true, modifiers: { select: { priceDelta: true } } } } } });
  const coupon = await tx.couponRedemption.findFirst({ where: { orderId, status: "APPLIED" }, select: { amount: true } });
  const gross = order.items.reduce((a, it) => a.plus(dMul(it.qty, D(it.unitPrice).plus(it.modifiers.reduce((m, x) => m.plus(D(x.priceDelta)), D(0))))), D(0));
  const lines = order.items.reduce((a, it) => a.plus(D(it.discount)), D(0));
  const manual = D(order.discount).minus(coupon ? D(coupon.amount) : 0);
  const staff = lines.plus(manual.lt(0) ? D(0) : manual);
  const percent = gross.gt(0) ? staff.div(gross).times(100) : D(0);
  return { gross, staff, percent };
}

/**
 * Call before a change that can raise a bill's discount percentage; call `check()` after it (same transaction). With the
 * policy off this costs one read and checks nothing. `check()` returns what the audit row should record.
 */
export async function discountGuardTx(tx: Tx, ctx: AccessContext, orderId: string, outletId: string) {
  const policy = await readPolicy(tx, ctx.organizationId);
  if (!policy.enforced) return { check: async () => null };
  const before = await staffDiscountTx(tx, orderId);
  return {
    check: async () => {
      const after = await staffDiscountTx(tx, orderId);
      const limit = discountLimitPct(ctx, outletId, policy);
      if (limit !== null && after.percent.gt(limit) && after.percent.gt(before.percent)) {
        throw new ForbiddenError(`This makes the bill's discount ${after.percent.toDecimalPlaces(2).toString()}%, above your limit of ${limit}%. Ask someone whose limit covers it (a manager or the owner) to apply it.`);
      }
      return { discountPct: after.percent.toDecimalPlaces(2).toString(), limitPct: limit };
    },
  };
}
