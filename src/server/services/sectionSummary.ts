/**
 * The key figures on a section's landing page (UI phase 5, 2026-12-02): what is waiting and what it adds up to, so the
 * section opens on what needs doing (the reference POS's module dashboards). Read-only counts and sums of one outlet,
 * each behind the permission of the page it links to. Stock figures come from the stock screens' own endpoints.
 */
import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import { type AccessContext, assertOutletAccess, ForbiddenError, NotFoundError } from "@/server/db/scope";
import { can } from "@/server/auth/rbac";
import { D, money } from "@/domain/money";

export type SummaryFigure = { key: string; label: string; value: string; hint?: string; href: string; tone?: "warn" | "ok" };
export const SUMMARY_SECTIONS = ["buying", "money", "guests"] as const;
export type SummarySection = (typeof SUMMARY_SECTIONS)[number];

const inputSchema = z.object({ outletId: z.string().min(1).max(64), section: z.enum(SUMMARY_SECTIONS) });
const m2 = (v: Parameters<typeof D>[0]) => money(D(v)).toFixed(2);
const DAY = 86_400_000;

export async function sectionSummary(db: PrismaClient, ctx: AccessContext, input: z.input<typeof inputSchema>, now = new Date()): Promise<SummaryFigure[]> {
  const { outletId, section } = inputSchema.parse(input);
  assertOutletAccess(ctx, outletId);
  if (!(await db.outlet.findFirst({ where: { id: outletId, organizationId: ctx.organizationId }, select: { id: true } }))) throw new NotFoundError("Outlet not found");
  const scope = { organizationId: ctx.organizationId, outletId };
  const may = (p: Parameters<typeof can>[1]) => can(ctx, p, outletId);
  const out: SummaryFigure[] = [];

  if (section === "buying") {
    if (!may("purchase.view")) throw new ForbiddenError("Buying figures need purchase access at this outlet");
    const [toApprove, onOrder, indents, unpaid] = await Promise.all([
      db.purchaseOrder.count({ where: { ...scope, status: "SUBMITTED" } }),
      db.purchaseOrder.aggregate({ where: { ...scope, status: { in: ["APPROVED", "ORDERED", "PARTIAL"] } }, _count: true, _sum: { total: true } }),
      db.purchaseIndent.count({ where: { ...scope, status: "SUBMITTED" } }),
      db.purchaseBill.aggregate({ where: { ...scope, status: { in: ["OPEN", "PARTIAL"] } }, _count: true, _sum: { total: true, paidAmount: true } }),
    ]);
    const due = D(unpaid._sum.total ?? 0).minus(D(unpaid._sum.paidAmount ?? 0));
    out.push(
      { key: "approve", label: "Purchase orders to approve", value: String(toApprove), href: "/procurement/purchase-orders", tone: toApprove ? "warn" : undefined },
      { key: "onOrder", label: "On order, not yet received", value: String(onOrder._count), hint: `Worth ₹${m2(onOrder._sum.total ?? 0)}`, href: "/procurement/grns" },
      { key: "indents", label: "Indents waiting", value: String(indents), href: "/procurement/indents", tone: indents ? "warn" : undefined },
      { key: "due", label: "Owed to vendors", value: `₹${m2(due)}`, hint: `${unpaid._count} unpaid ${unpaid._count === 1 ? "bill" : "bills"}`, href: "/procurement/payments", tone: due.gt(0) ? "warn" : undefined },
    );
  }

  if (section === "money") {
    if (!may("finance.view")) throw new ForbiddenError("Money figures need finance access at this outlet");
    const since30 = new Date(now.getTime() - 30 * DAY);
    const [expenses, refunds, unpaid] = await Promise.all([
      db.expense.aggregate({ where: { ...scope, voidedAt: null, spentAt: { gte: since30 } }, _sum: { amount: true }, _count: true }),
      db.refund.aggregate({ where: { ...scope, createdAt: { gte: since30 } }, _sum: { amount: true }, _count: true }),
      db.purchaseBill.aggregate({ where: { ...scope, status: { in: ["OPEN", "PARTIAL"] } }, _sum: { total: true, paidAmount: true } }),
    ]);
    out.push(
      { key: "expenses", label: "Expenses, last 30 days", value: `₹${m2(expenses._sum.amount ?? 0)}`, hint: `${expenses._count} entries`, href: "/finance/expenses" },
      { key: "refunds", label: "Refunds, last 30 days", value: `₹${m2(refunds._sum.amount ?? 0)}`, hint: `${refunds._count} refunds`, href: "/finance/payments" },
      { key: "due", label: "Owed to vendors", value: `₹${m2(D(unpaid._sum.total ?? 0).minus(D(unpaid._sum.paidAmount ?? 0)))}`, href: "/procurement/payments" },
    );
  }

  if (section === "guests") {
    if (!may("customer.view")) throw new ForbiddenError("Guest figures need customer access");
    const since30 = new Date(now.getTime() - 30 * DAY);
    const [guests, fresh, feedback, unhappy] = await Promise.all([
      db.customer.count({ where: { organizationId: ctx.organizationId } }),
      db.customer.count({ where: { organizationId: ctx.organizationId, createdAt: { gte: since30 } } }),
      db.feedback.aggregate({ where: { organizationId: ctx.organizationId, outletId, createdAt: { gte: since30 } }, _avg: { rating: true }, _count: true }),
      db.feedback.count({ where: { organizationId: ctx.organizationId, outletId, createdAt: { gte: since30 }, rating: { lte: 2 } } }),
    ]);
    out.push(
      { key: "guests", label: "Guests on record", value: String(guests), hint: `${fresh} new in 30 days`, href: "/customers" },
      { key: "rating", label: "Average rating, 30 days", value: feedback._count ? (feedback._avg.rating ?? 0).toFixed(1) : "—", hint: `${feedback._count} ratings`, href: "/customers/feedback" },
      { key: "unhappy", label: "Unhappy guests, 30 days", value: String(unhappy), hint: "Rated 1 or 2", href: "/customers/feedback", tone: unhappy ? "warn" : undefined },
    );
    if (may("growth.view")) {
      const coupons = await db.coupon.count({ where: { organizationId: ctx.organizationId, active: true } });
      out.push({ key: "coupons", label: "Active coupons", value: String(coupons), href: "/customers/coupons" });
    }
  }
  return out;
}
