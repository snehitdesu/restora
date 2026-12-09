/**
 * UX plan §2: the owner's watch list carries rupee values (what complimentary bills gave away, what cancelled orders
 * were worth) and is shown largest rupee impact first.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { systemContext } from "@/server/auth/context";
import { ownerOverview } from "@/server/services/ownerOverview";
import { watchRows } from "@/features/dashboard/OwnerOverview";

const RUN = Date.now().toString(36);
let orgId: string, A: string;
const NOW = new Date("2026-12-09T08:00:00Z");
const order = (status: string, subtotal: number, discount = 0, total = subtotal - discount) =>
  prisma.order.create({ data: { organizationId: orgId, outletId: A, status, channel: "DINE_IN", source: "POS", subtotal, discount, total, createdAt: new Date("2026-12-09T06:00:00Z") } });

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `Watch ${RUN}`, timezone: "Asia/Kolkata" } })).id;
  A = (await prisma.outlet.create({ data: { organizationId: orgId, code: `WV${RUN}`, name: "Watch", timezone: "Asia/Kolkata" } })).id;
  await order("PAID", 500, 50);
  await order("PAID", 300, 300, 0); // complimentary: ₹300 given free
  await order("PAID", 200, 200, 0); // complimentary: ₹200 given free
  await order("CANCELLED", 900);
  await order("CANCELLED", 100);
});
afterAll(async () => { await prisma.$disconnect(); });

describe("watch list values", () => {
  it("counts what complimentary bills gave away and what cancelled orders were worth", async () => {
    const o = await ownerOverview(prisma, systemContext(orgId, [A]), { outletId: A, period: "today" }, NOW);
    expect(o.watch).toMatchObject({ discountedBills: 3, complimentaryBills: 2, complimentaryValue: "500.00", cancelledOrders: 2, cancelledValue: "1000.00" });
  });

  it("is shown largest rupee impact first; tickets and reprints, which have no value, follow", () => {
    const rows = watchRows({
      watch: { discountedBills: 3, discountTotal: "550.00", complimentaryBills: 2, complimentaryValue: "500.00", cancelledOrders: 2, cancelledValue: "1000.00", cancelledKots: 4, reprints: 1 },
      refunds: { count: 1, amount: "120.00" },
    });
    expect(rows.map((r) => r.label)).toEqual(["Cancelled orders", "Bills with a discount", "Complimentary bills", "Refunds", "Cancelled KOTs", "Reprints"]);
    expect(rows[0].hint).toBe("₹1,000.00 of orders");
    expect(rows[2].hint).toBe("₹500.00 given free");
  });
});
