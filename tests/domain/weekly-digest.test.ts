/** Must-do (customer success): the weekly owner digest — last week against the week before, per real outlet. */
import { describe, it, expect, beforeAll } from "vitest";
import { prisma } from "@/server/db/client";
import { systemContext } from "@/server/auth/context";
import { createMenuItem } from "@/server/services/menu";
import { placeOrder } from "@/server/services/orders";
import { createPayment, verifyPayment } from "@/server/services/payment";
import { settleAfterCommit } from "@/server/services/afterCommit";
import { buildWeeklyDigest, mondayOf } from "@/server/services/digest";
import { sendWeeklyDigest } from "@/server/services/lifecycle";
import { num } from "@/domain/money";

const RUN = Date.now().toString(36);
let orgId: string, outletId: string, training: string, dosa: string;
const weekStart = mondayOf(new Date().toISOString().slice(0, 10));

async function sale(at: string, qty: number) {
  const ctx = systemContext(orgId, [outletId, training]);
  const o = await placeOrder(ctx, { outletId: at, channel: "TAKEAWAY", submit: true, items: [{ menuItemId: dosa, qty }] });
  const order = await prisma.order.findUniqueOrThrow({ where: { id: o.id } });
  await verifyPayment(ctx, (await createPayment(ctx, o.id, { method: "CASH", amount: num(order.total) })).id);
  await settleAfterCommit();
}

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `Weekly ${RUN}` } })).id;
  outletId = (await prisma.outlet.create({ data: { organizationId: orgId, code: `WK${RUN}`, name: "Main" } })).id;
  training = (await prisma.outlet.create({ data: { organizationId: orgId, code: `WT${RUN}`, name: "Practice", isTraining: true } })).id;
  dosa = (await createMenuItem(systemContext(orgId, [outletId, training]), { name: `Dosa ${RUN}`, price: 100, taxPct: 5 })).id;
  await sale(outletId, 2);
  await sale(outletId, 1);
  await sale(training, 5);
});

describe("weekly digest", () => {
  it("Monday is found for any day", () => {
    expect(mondayOf("2026-11-30")).toBe("2026-11-30");
    expect(mondayOf("2026-12-06")).toBe("2026-11-30");
    expect(mondayOf("2026-12-01")).toBe("2026-11-30");
  });

  it("sums this week per real outlet with top dishes, leaves training outlets out, and compares with the week before", async () => {
    const d = await buildWeeklyDigest(prisma, orgId, weekStart);
    expect(d.outlets.map((o) => o.name)).toEqual(["Main"]);
    const main = d.outlets[0];
    expect(main).toMatchObject({ orders: 2, ordersBefore: 0, revenueChangePct: null });
    expect(main.revenue).toBeCloseTo(315, 2);
    expect(main.topDishes).toEqual([{ name: `Dosa ${RUN}`, qty: 3 }]);
    expect(d.text).toContain("Main: 2 orders");
  });

  it("a Monday run leaves one bell note per outlet, for the week before", async () => {
    const nextMonday = new Date(Date.parse(`${weekStart}T00:00:00Z`) + 7 * 86_400_000).toISOString().slice(0, 10);
    const r = await sendWeeklyDigest(prisma, orgId, nextMonday);
    expect(r).toMatchObject({ weekStart, outlets: 1 });
    const n = await prisma.notification.findMany({ where: { organizationId: orgId, type: "WEEKLY_SUMMARY" } });
    expect(n).toHaveLength(1);
    expect(n[0].title).toContain("2 orders");
  });
});
