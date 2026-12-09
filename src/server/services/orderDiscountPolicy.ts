/**
 * Staff discount limits (production hardening, Batch 1.3).
 *
 * The limits are the Owner's to set (DiscountPolicy, one row per organization). Enabled 2026-10-27 with the approved
 * limits (cashier 5 %, manager 20 %, admin / area manager 100 %, Owner unlimited): an organization with no row is
 * enforced at those limits. Only an Owner's saved row can change them or switch them off (`enforced` false: any holder
 * of order.discount may discount up to the bill, as before 2026-10-27).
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
 * grows; a split may still not leave either bill above the larger of the source bill's percentage and the person's
 * limit (`assertSplitWithinLimitTx`), so discounts cannot be gathered onto one bill and topped up on the other. Merges
 * refuse a bill with an order discount (orderOps.ts); a merged bill's percentage is the value-weighted average of two
 * bills that were each within someone's limit, so it never exceeds the higher of them.
 *
 * In-place approval (WS07, server/auth/staffPin.ts): a larger discount is applied either by a person whose own login
 * covers it, or by the cashier with a one-shot PIN approval from someone whose limit covers it (a manager or the
 * owner at the terminal). The approval is consumed in the same transaction as the discount, the approver's limit is
 * re-read then, and the audit row names both people.
 */
import type { Prisma, PrismaClient } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/server/db/client";
import { type AccessContext, ForbiddenError } from "@/server/db/scope";
import { assertCan, can } from "@/server/auth/rbac";
import { consumePinApprovalTx } from "@/server/auth/staffPin";
import { writeAudit } from "@/server/audit/log";
import { runInTx } from "@/server/services/_workflow";
import { D, dMul, num } from "@/domain/money";

type Tx = Prisma.TransactionClient;

/** Approved 2026-10-27; the limits in force for an organization that has not saved its own. */
export const APPROVED_DISCOUNT_LIMITS = { cashierMaxPct: 5, managerMaxPct: 20, adminMaxPct: 100 } as const;

export type DiscountPolicyView = { enforced: boolean; cashierMaxPct: number; managerMaxPct: number; adminMaxPct: number; refundLimit: number | null; updatedAt: Date | null; updatedById: string | null };

async function readPolicy(db: PrismaClient | Tx, organizationId: string): Promise<DiscountPolicyView> {
  const row = await db.discountPolicy.findUnique({ where: { organizationId } });
  if (!row) return { enforced: true, ...APPROVED_DISCOUNT_LIMITS, refundLimit: null, updatedAt: null, updatedById: null };
  return { enforced: row.enforced, cashierMaxPct: num(row.cashierMaxPct), managerMaxPct: num(row.managerMaxPct), adminMaxPct: num(row.adminMaxPct), refundLimit: row.refundLimit == null ? null : num(row.refundLimit), updatedAt: row.updatedAt, updatedById: row.updatedById };
}

/** The policy, and the caller's own limit at an outlet (null = no limit). Anyone who may discount or run the org may read it. */
export async function getDiscountPolicy(ctx: AccessContext, input: { outletId?: unknown } = {}, db: PrismaClient = prisma) {
  const outletId = z.string().min(1).optional().parse(input.outletId);
  if (!can(ctx, "org.manage") && !can(ctx, "order.discount", outletId)) assertCan(ctx, "order.discount", outletId);
  const policy = await readPolicy(db, ctx.organizationId);
  return { ...policy, myLimitPct: policy.enforced ? discountLimitPct(ctx, outletId, policy) : null };
}

const pct = z.number().min(0, "A limit cannot be negative").max(100, "A limit is at most 100%");
const policySchema = z.object({ enforced: z.boolean(), cashierMaxPct: pct, managerMaxPct: pct, adminMaxPct: pct, refundLimit: z.number().positive("A refund limit must be above zero").max(10_000_000).multipleOf(0.01).nullish() }).strict()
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

/**
 * The Owner's refund limit (owner decision 2026-12-01): a refund above it is made by the Owner. Off until the Owner sets
 * it. Checked before a gateway is asked, so a refused refund never reaches the payment provider.
 */
export async function assertRefundWithinLimit(db: PrismaClient | Tx, ctx: AccessContext, amount: number | Prisma.Decimal) {
  if (ctx.isSuperAdmin || ctx.roles.includes("OWNER")) return;
  const row = await db.discountPolicy.findUnique({ where: { organizationId: ctx.organizationId }, select: { refundLimit: true } });
  if (row?.refundLimit != null && D(amount).gt(D(row.refundLimit))) {
    throw new ForbiddenError(`Refunds above ₹${D(row.refundLimit).toFixed(2)} are made by the Owner. Ask the Owner to make this refund.`);
  }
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
  return { gross, staff, percent, lines: order.items.length };
}

/** Thrown when the discount is above the person's limit: the client may offer the in-place PIN approval. */
export class DiscountLimitError extends ForbiddenError {
  details: { code: "DISCOUNT_LIMIT"; discountPct: string; limitPct: number; approvalScope: "order.discount"; targetId: string };
  constructor(discountPct: string, limitPct: number, orderId: string) {
    super(`This makes the bill's discount ${discountPct}%, above your limit of ${limitPct}%. Ask a manager or the owner to approve it with their PIN, or to apply it themselves.`);
    this.name = "DiscountLimitError";
    this.details = { code: "DISCOUNT_LIMIT", discountPct, limitPct, approvalScope: "order.discount", targetId: orderId };
  }
}

/**
 * Call before a change that can raise a bill's discount percentage; call `check()` after it (same transaction). With the
 * policy off this costs one read and checks nothing. `check()` returns what the audit row should record.
 *
 * `approvalToken`: a one-shot PIN approval for `order.discount` on this order. It is consumed only when the change
 * would otherwise be refused, and only passes when the approver's OWN limit (re-read now) covers the result.
 */
export async function discountGuardTx(tx: Tx, ctx: AccessContext, orderId: string, outletId: string, approvalToken?: string) {
  const policy = await readPolicy(tx, ctx.organizationId);
  if (!policy.enforced) return { check: async () => null };
  const before = await staffDiscountTx(tx, orderId);
  return {
    check: async () => {
      const after = await staffDiscountTx(tx, orderId);
      const limit = discountLimitPct(ctx, outletId, policy);
      const pct = after.percent.toDecimalPlaces(2).toString();
      if (limit !== null && after.percent.gt(limit) && after.percent.gt(before.percent)) {
        if (!approvalToken) throw new DiscountLimitError(pct, limit, orderId);
        const approval = await consumePinApprovalTx(tx, { token: approvalToken, scope: "order.discount", targetId: orderId, outletId, requester: ctx });
        const approverLimit = discountLimitPct(approval.approverCtx, outletId, policy);
        if (approverLimit !== null && after.percent.gt(approverLimit)) {
          throw new ForbiddenError(`This makes the bill's discount ${pct}%, above the approver's limit of ${approverLimit}%. Ask someone whose limit covers it.`);
        }
        return { discountPct: pct, limitPct: limit, approvedById: approval.approverId, approvalId: approval.approvalId, approverLimitPct: approverLimit };
      }
      return { discountPct: pct, limitPct: limit };
    },
  };
}

/**
 * After a split (same transaction): neither bill may end above the larger of the source bill's percentage before the
 * split and the person's limit. Line discounts travel with their lines, so without this a cashier could move a
 * discounted line onto its own bill and give the rest of the bill a fresh discount of their own.
 */
export async function assertSplitWithinLimitTx(tx: Tx, ctx: AccessContext, outletId: string, sourcePercent: Prisma.Decimal | null, orderIds: string[]) {
  if (sourcePercent === null) return null;
  const policy = await readPolicy(tx, ctx.organizationId);
  const limit = discountLimitPct(ctx, outletId, policy);
  if (limit === null) return null;
  const ceiling = sourcePercent.gt(limit) ? sourcePercent : D(limit);
  for (const id of orderIds) {
    const { gross, staff, percent, lines } = await staffDiscountTx(tx, id);
    // The shares are rounded to the paisa (the order discount's and each divided line's), so a bill may end that much
    // above an even share: allow one paisa per rounded amount, never more.
    if (staff.gt(gross.times(ceiling).div(100).plus(D("0.01").times(lines + 1)))) {
      throw new ForbiddenError(`This split leaves one bill with a ${percent.toDecimalPlaces(2).toString()}% discount, above your limit of ${limit}%. Move the discounted lines differently, or ask someone whose limit covers it (a manager or the owner) to split the bill.`);
    }
  }
  return { limitPct: limit };
}

/** The source bill's percentage before a split, or null when the policy is off (nothing to check). */
export async function splitDiscountBaselineTx(tx: Tx, ctx: AccessContext, orderId: string) {
  const policy = await readPolicy(tx, ctx.organizationId);
  return policy.enforced ? (await staffDiscountTx(tx, orderId)).percent : null;
}
