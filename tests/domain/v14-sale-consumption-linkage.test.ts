/**
 * V-14: are SALE_CONSUMPTION ledger rows reliably linked to the order that caused them? Established here, not
 * assumed. Finding: NO, not reliably.
 *  - The ledger has no relation to Order: the link is a soft (sourceType, sourceId) pair, never enforced.
 *  - recordSaleConsumption labels a row "ORDER" by default even when no order id is given.
 *  - Unmapped-sale catch-up rows (services/unmapped.ts) are sourceType MANUAL with sourceId = the UnmappedSale, an
 *    aggregate over many orders by POS code (asserted here from the schema: UnmappedSale has no order field).
 * Only consumeInventoryForOrder writes ("ORDER", orderId). The Owner Dashboard therefore reads cost coverage from the
 * order line (OrderItem.lineCost), never by joining the ledger to orders.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db/client";
import { systemContext } from "@/server/auth/context";
import { recordSaleConsumption } from "@/server/services/inventory";

const RUN = Date.now().toString(36);
let orgId: string, outlet: string, material: string;

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `V14 ${RUN}`, timezone: "Asia/Kolkata" } })).id;
  outlet = (await prisma.outlet.create({ data: { organizationId: orgId, code: `V14${RUN}`, name: "V14", timezone: "Asia/Kolkata" } })).id;
  const kg = (await prisma.unit.create({ data: { organizationId: orgId, code: `kg${RUN}`, name: "kg" } })).id;
  material = (await prisma.material.create({ data: { organizationId: orgId, sku: `rice-${RUN}`, name: "Rice", baseUnitId: kg } })).id;
});

afterAll(async () => { await prisma.$disconnect(); });

const model = (name: string) => Prisma.dmmf.datamodel.models.find((m) => m.name === name)!;

describe("V-14: SALE_CONSUMPTION → order linkage", () => {
  it("the ledger has no database relation to Order (the link is an unenforced sourceType / sourceId pair)", () => {
    const ledger = model("InventoryLedger");
    expect(ledger.fields.some((f) => f.kind === "object" && f.type === "Order")).toBe(false);
    expect(ledger.fields.find((f) => f.name === "sourceId")?.isRequired).toBe(false);
  });

  it("a SALE_CONSUMPTION row can claim sourceType ORDER with no order id at all", async () => {
    const row = await recordSaleConsumption(systemContext(orgId, [outlet]), { outletId: outlet, materialId: material, quantity: 1, rate: 10 });
    expect(row.txnType).toBe("SALE_CONSUMPTION");
    expect(row.sourceType).toBe("ORDER");
    expect(row.sourceId).toBeNull();
  });

  it("an unmapped-sale aggregate carries no order reference, so its catch-up consumption cannot point at one", () => {
    const fields = model("UnmappedSale").fields.map((f) => f.name);
    expect(fields.some((f) => /order/i.test(f))).toBe(false);
  });
});
