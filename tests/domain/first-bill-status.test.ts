/**
 * Roadmap G-40: the setup status carries the path to a first bill: tables, printers, the first paid bill (the earliest,
 * refunded ones included; open or cancelled orders never count) and when the restaurant was created.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { systemContext } from "@/server/auth/context";
import { setupStatus } from "@/server/services/setup";

const RUN = Date.now().toString(36);
let orgId: string, A: string;
const order = (status: string, paidAt: Date | null) =>
  prisma.order.create({ data: { organizationId: orgId, outletId: A, status, channel: "TAKEAWAY", source: "POS", subtotal: 100, total: 100, paidAt } });

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `FB ${RUN}` } })).id;
  A = (await prisma.outlet.create({ data: { organizationId: orgId, code: `FB${RUN}`, name: "First bill" } })).id;
});
afterAll(async () => { await prisma.$disconnect(); });

describe("setup status: the path to a first bill", () => {
  it("a new restaurant has no tables, printers or bill yet", async () => {
    const s = await setupStatus(prisma, systemContext(orgId, [A]));
    expect(s).toMatchObject({ tables: 0, printers: 0, firstBillAt: null });
    expect(Number.isNaN(Date.parse(s.startedAt))).toBe(false);
  });

  it("counts tables and printers, and finds the earliest paid bill (refunded ones too, never open or cancelled)", async () => {
    await prisma.restaurantTable.create({ data: { organizationId: orgId, outletId: A, code: `T1-${RUN}`, capacity: 4 } });
    await prisma.printer.create({ data: { organizationId: orgId, outletId: A, name: "Counter", role: "RECEIPT", transport: "SIMULATED" } });
    await order("OPEN", null);
    await order("CANCELLED", null);
    await order("PAID", new Date("2026-12-09T05:00:00Z"));
    await order("REFUNDED", new Date("2026-12-09T04:30:00Z"));
    const s = await setupStatus(prisma, systemContext(orgId, [A]));
    expect(s).toMatchObject({ tables: 1, printers: 1, firstBillAt: "2026-12-09T04:30:00.000Z" });
  });
});
