/**
 * Roadmap G-32: the morning summary carries each outlet's week from the profit cockpit, and is e-mailed to the Owners.
 *
 *  - an outlet with sales in the 7 days ending on the summary's day gets "Last 7 days: food cost …% (…% of sales
 *    costed), wastage …"; one with no sales gets no such line; too little costed says "not enough recipes yet";
 *  - by e-mail, when e-mail is connected: once per active Owner per day (address masked in the outbox), never to a
 *    manager or an Owner whose account is off; without an e-mail connection nothing is queued.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { contextFromMemberships, systemContext } from "@/server/auth/context";
import { buildDigest, digestPreview, profitLine } from "@/server/services/digest";
import { queueDigestEmails } from "@/server/services/messaging";
import { connectMock } from "./growthSupport";

const RUN = Date.now().toString(36);
const ist = (date: string, hhmm: string) => new Date(`${date}T${hhmm}:00+05:30`);
let orgId: string, A: string, quiet: string;

async function paid(outletId: string, at: Date, lines: Array<{ name: string; value: number; cost: number | null }>) {
  const subtotal = lines.reduce((a, l) => a + l.value, 0);
  await prisma.order.create({
    data: {
      organizationId: orgId, outletId, status: "PAID", channel: "DINE_IN", source: "POS", subtotal, discount: 0, tax: 0, total: subtotal, createdAt: at, paidAt: at,
      items: { create: lines.map((l) => ({ organizationId: orgId, outletId, name: l.name, unitPrice: l.value, lineTotal: l.value, lineCost: l.cost })) },
    },
  });
}
async function person(role: string, opts: { active?: boolean } = {}) {
  const u = await prisma.user.create({ data: { organizationId: orgId, email: `${role.toLowerCase()}-${Math.random().toString(36).slice(2, 8)}-${RUN}@digest.test`, name: role, passwordHash: "x", active: opts.active ?? true } });
  await prisma.membership.create({ data: { organizationId: orgId, userId: u.id, outletId: null, role } });
  return u;
}

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `Digest ${RUN}`, timezone: "Asia/Kolkata" } })).id;
  A = (await prisma.outlet.create({ data: { organizationId: orgId, code: `DGA${RUN}`, name: "Andheri", timezone: "Asia/Kolkata" } })).id;
  quiet = (await prisma.outlet.create({ data: { organizationId: orgId, code: `DGQ${RUN}`, name: "Quiet", timezone: "Asia/Kolkata" } })).id;
  const kg = (await prisma.unit.create({ data: { organizationId: orgId, code: `kg${RUN}`, name: "kg", kind: "WEIGHT" } })).id;
  const oil = (await prisma.material.create({ data: { organizationId: orgId, sku: `oil-${RUN}`, name: `Oil ${RUN}`, baseUnitId: kg } })).id;
  // The summary day is 10 June: its week is 4-10 June.
  await paid(A, ist("2026-06-10", "13:00"), [{ name: "Dosa", value: 400, cost: 120 }, { name: "Idli", value: 300, cost: 90 }, { name: "Open item", value: 300, cost: null }]);
  await prisma.inventoryLedger.create({ data: { organizationId: orgId, outletId: A, materialId: oil, txnType: "WASTAGE", qty: -1, rate: 70, amount: -70, createdAt: ist("2026-06-08", "15:00") } });
});
afterAll(async () => { await prisma.$disconnect(); });

describe("the summary preview on screen", () => {
  it("shows a Manager only their own outlet and none of the week's profit lines; an Owner sees every outlet", async () => {
    const outlets = [{ id: A, active: true }, { id: quiet, active: true }];
    const manager = contextFromMemberships({ id: `mgr-${RUN}`, organizationId: orgId, isSuperAdmin: false }, [{ role: "MANAGER", outletId: quiet }], outlets);
    const m = await digestPreview(prisma, manager, "2026-06-10");
    expect(m.outlets.map((o) => o.outletId)).toEqual([quiet]);
    expect(m.text).not.toContain("Andheri");
    const managerA = contextFromMemberships({ id: `mga-${RUN}`, organizationId: orgId, isSuperAdmin: false }, [{ role: "MANAGER", outletId: A }], outlets);
    const ma = await digestPreview(prisma, managerA, "2026-06-10");
    expect(ma.outlets.map((o) => [o.outletId, o.profit])).toEqual([[A, null]]);
    expect(ma.text).not.toContain("Last 7 days");
    const owner = contextFromMemberships({ id: `own-${RUN}`, organizationId: orgId, isSuperAdmin: false }, [{ role: "OWNER", outletId: null }], outlets);
    const o = await digestPreview(prisma, owner, "2026-06-10");
    expect(o.outlets.map((x) => x.outletId).sort()).toEqual([A, quiet].sort());
    expect(o.outlets.find((x) => x.outletId === A)!.profit).not.toBeNull();
  });
});

describe("the week in the morning summary", () => {
  it("each outlet with sales gets its week; an outlet without sales does not", async () => {
    const d = await buildDigest(prisma, orgId, "2026-06-10");
    const andheri = d.outlets.find((o) => o.outletId === A)!;
    expect(andheri.profit).toEqual({ foodCostPct: 30, coveragePct: 70, wastage: 70, countLoss: null, priceRises: 0 });
    expect(d.outlets.find((o) => o.outletId === quiet)!.profit).toBeNull();
    expect(d.text.split("\n")).toEqual([
      `Digest ${RUN} summary for 2026-06-10`,
      "Andheri: 1 orders, Rs.1,000.00 (avg Rs.1,000.00)",
      "  Last 7 days: food cost 30% (70% of sales costed), wastage Rs.70.00",
      "Quiet: 0 orders, Rs.0.00",
    ]);
  });

  it("says when too little of the sales carry a recipe cost, and leaves out what is zero", () => {
    expect(profitLine({ foodCostPct: null, coveragePct: 40, wastage: 0, countLoss: 0, priceRises: 0 })).toBe("  Last 7 days: food cost: not enough recipes yet (40% of sales costed)");
    expect(profitLine({ foodCostPct: 31.5, coveragePct: 92, wastage: 1250.5, countLoss: 130, priceRises: 2 })).toBe("  Last 7 days: food cost 31.5% (92% of sales costed), wastage Rs.1,250.50, stock missing at counts Rs.130.00, 2 supplier price rises");
  });
});

describe("the summary by e-mail", () => {
  it("nothing without an e-mail connection; then once per active Owner per day, never to a manager or a switched-off Owner", async () => {
    const owner = await person("OWNER");
    await person("OWNER", { active: false });
    await person("MANAGER");
    const ctx = systemContext(orgId);
    expect(await queueDigestEmails(ctx, { date: "2026-06-10", subject: "s", body: "b" })).toEqual({ queued: 0, reason: "E-mail is not connected" });
    await connectMock(orgId);
    expect(await queueDigestEmails(ctx, { date: "2026-06-10", subject: `Digest ${RUN} summary for 2026-06-10`, body: "the text" })).toEqual({ queued: 1 });
    expect(await queueDigestEmails(ctx, { date: "2026-06-10", subject: "again", body: "again" })).toEqual({ queued: 0 });
    const rows = await prisma.integrationDelivery.findMany({ where: { organizationId: orgId, sourceType: "Digest" } });
    expect(rows).toHaveLength(1);
    expect(rows[0].idempotencyKey).toBe(`digest-email:${orgId}:2026-06-10:${owner.id}`);
    expect(rows[0].target).not.toContain(owner.email);
    expect(JSON.parse(rows[0].payload)).toMatchObject({ template: "DAILY_SUMMARY", channel: "EMAIL", subject: `Digest ${RUN} summary for 2026-06-10`, body: "the text" });
  });
});
