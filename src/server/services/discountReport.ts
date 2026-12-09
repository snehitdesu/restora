/**
 * Discounts, staff meals and complimentary items for a period, grouped by reason and by person, read from the audit
 * rows that applyDiscount writes (reason, kind, who, how much). Nothing new is stored. A discount given before reasons
 * were required shows under "No reason recorded". Needs reports.view.
 */
import type { PrismaClient } from "@prisma/client";
import { type AccessContext, assertOutletAccess } from "@/server/db/scope";
import { assertCan } from "@/server/auth/rbac";
import { discountKind, discountReasonLabel, type DiscountKind } from "@/domain/discountReasons";

const MAX_ROWS = 5000;
type Json = Record<string, unknown>;
const parse = (s: string | null): Json => { try { const v = s ? JSON.parse(s) : null; return v && typeof v === "object" ? (v as Json) : {}; } catch { return {}; } };
const rupees = (v: unknown): number => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const paise = (n: number) => Math.round(n * 100);

export type DiscountGroup = { key: string; label: string; count: number; amount: number };
export type DiscountReport = {
  from: string; to: string; truncated: boolean;
  totals: Record<DiscountKind, { count: number; amount: number }>;
  byReason: DiscountGroup[];
  byPerson: Array<DiscountGroup & { kinds: Record<DiscountKind, number> }>;
};

export async function discountReport(db: PrismaClient, ctx: AccessContext, input: { outletId: string; from: Date; to: Date }): Promise<DiscountReport> {
  assertOutletAccess(ctx, input.outletId);
  assertCan(ctx, "reports.view", input.outletId);
  const rows = await db.auditLog.findMany({
    where: { organizationId: ctx.organizationId, outletId: input.outletId, entityType: "Order", action: "UPDATE", createdAt: { gte: input.from, lte: input.to } },
    orderBy: { createdAt: "asc" },
    take: MAX_ROWS + 1,
    select: { actorId: true, before: true, after: true },
  });
  const truncated = rows.length > MAX_ROWS;
  const totals: DiscountReport["totals"] = { DISCOUNT: { count: 0, amount: 0 }, STAFF_MEAL: { count: 0, amount: 0 }, COMPLIMENTARY: { count: 0, amount: 0 } };
  const byReason = new Map<string, { label: string; count: number; paise: number }>();
  const byPerson = new Map<string, { count: number; paise: number; kinds: Record<DiscountKind, number> }>();
  for (const r of rows.slice(0, MAX_ROWS)) {
    const before = parse(r.before), after = parse(r.after);
    if (!("discount" in after) || !("discount" in before)) continue; // not a discount change
    const added = paise(rupees(after.discount)) - paise(rupees(before.discount));
    if (added <= 0) continue; // a discount taken off or unchanged
    const code = typeof after.reason === "string" ? after.reason : "";
    const kind = discountKind(code);
    totals[kind].count++;
    totals[kind].amount += added / 100;
    const reason = byReason.get(code) ?? { label: discountReasonLabel(code), count: 0, paise: 0 };
    reason.count++; reason.paise += added; byReason.set(code, reason);
    const who = r.actorId ?? "system";
    const person = byPerson.get(who) ?? { count: 0, paise: 0, kinds: { DISCOUNT: 0, STAFF_MEAL: 0, COMPLIMENTARY: 0 } };
    person.count++; person.paise += added; person.kinds[kind] += added / 100; byPerson.set(who, person);
  }
  const ids = [...byPerson.keys()].filter((k) => k !== "system");
  const users = ids.length ? await db.user.findMany({ where: { id: { in: ids }, organizationId: ctx.organizationId }, select: { id: true, name: true } }) : [];
  const name = new Map(users.map((u) => [u.id, u.name]));
  const round = (n: number) => Math.round(n * 100) / 100;
  for (const k of Object.keys(totals) as DiscountKind[]) totals[k].amount = round(totals[k].amount);
  return {
    from: input.from.toISOString(), to: input.to.toISOString(), truncated, totals,
    byReason: [...byReason.entries()].map(([key, v]) => ({ key: key || "NONE", label: v.label, count: v.count, amount: v.paise / 100 })).sort((a, b) => b.amount - a.amount),
    byPerson: [...byPerson.entries()].map(([key, v]) => ({ key, label: key === "system" ? "System" : (name.get(key) ?? "Former staff"), count: v.count, amount: v.paise / 100, kinds: { DISCOUNT: round(v.kinds.DISCOUNT), STAFF_MEAL: round(v.kinds.STAFF_MEAL), COMPLIMENTARY: round(v.kinds.COMPLIMENTARY) } })).sort((a, b) => b.amount - a.amount),
  };
}
