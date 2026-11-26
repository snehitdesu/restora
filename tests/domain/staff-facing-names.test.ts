/**
 * OPS-M1: errors a store keeper reads while receiving goods, posting opening stock, converting units or writing off
 * wastage name the material (and the unit), never a database id. Before, the screen showed for example
 * "Receiving 11 of material cmw4k…x exceeds the 10 still open on PO-0001", which cannot be matched to a line on the
 * delivery note. The business rules themselves are unchanged: every case below is still refused.
 * Real services on the isolated test database.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { systemContext } from "@/server/auth/context";
import type { AccessContext } from "@/server/db/scope";
import { recordOpeningStock } from "@/server/services/inventory";
import { createPurchaseOrder, transitionPurchaseOrder, createGRN } from "@/server/services/procurement";
import { createWastage, postWastage } from "@/server/services/wastage";
import { materialName, UNKNOWN_MATERIAL } from "@/server/services/displayNames";

const RUN = Date.now().toString(36);
let orgId: string, A: string, sys: AccessContext, manager: AccessContext, store: AccessContext;
let kg: string, box: string, vendor: string, rice: string, chicken: string, foreignMaterial: string;

const role = (id: string, r: string): AccessContext => ({ userId: `${id}-${RUN}`, organizationId: orgId, outletIds: [A], roles: [r], outletRoles: { [A]: [r] }, orgRoles: [], isOrgWide: false, isSuperAdmin: false });

/** The message of the error a call is refused with (it must be refused). */
async function refusal(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error("expected the call to be refused");
}
const noId = (msg: string, ...ids: string[]) => {
  for (const id of ids) expect(msg, msg).not.toContain(id);
};

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `Names ${RUN}` } })).id;
  A = (await prisma.outlet.create({ data: { organizationId: orgId, code: `NM${RUN}`, name: "Names A" } })).id;
  sys = systemContext(orgId, [A]);
  manager = role("mgr", "MANAGER");
  store = role("store", "STORE");
  kg = (await prisma.unit.create({ data: { organizationId: orgId, code: `kg${RUN}`, name: "kg", kind: "WEIGHT" } })).id;
  box = (await prisma.unit.create({ data: { organizationId: orgId, code: `box${RUN}`, name: "box", kind: "COUNT" } })).id;
  vendor = (await prisma.vendor.create({ data: { organizationId: orgId, name: `Vendor ${RUN}` } })).id;
  rice = (await prisma.material.create({ data: { organizationId: orgId, sku: `RICE-${RUN}`, name: `Basmati rice ${RUN}`, baseUnitId: kg } })).id;
  chicken = (await prisma.material.create({ data: { organizationId: orgId, sku: `CHK-${RUN}`, name: `Chicken ${RUN}`, baseUnitId: kg } })).id;
  const otherOrg = (await prisma.organization.create({ data: { name: `Names other ${RUN}` } })).id;
  const otherKg = (await prisma.unit.create({ data: { organizationId: otherOrg, code: `kg${RUN}`, name: "kg", kind: "WEIGHT" } })).id;
  foreignMaterial = (await prisma.material.create({ data: { organizationId: otherOrg, sku: `SECRET-${RUN}`, name: `Secret recipe base ${RUN}`, baseUnitId: otherKg } })).id;
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("staff-facing errors name the material, never its id (OPS-M1)", () => {
  it("goods receipt against a purchase order: not on the PO, more than is open, more rejected than delivered", async () => {
    const po = await createPurchaseOrder(manager, { outletId: A, vendorId: vendor, lines: [{ materialId: rice, qty: 10, rate: 40 }] });
    for (const to of ["SUBMITTED", "APPROVED"] as const) await transitionPurchaseOrder(manager, po.id, to);

    const notOnPo = await refusal(createGRN(store, { outletId: A, vendorId: vendor, poId: po.id, lines: [{ materialId: chicken, qty: 5, rate: 40 }] }));
    expect(notOnPo).toBe(`"Chicken ${RUN}" is not on purchase order ${po.number}`);
    noId(notOnPo, chicken, po.id);

    const tooMuch = await refusal(createGRN(store, { outletId: A, vendorId: vendor, poId: po.id, lines: [{ materialId: rice, qty: 11, rate: 40 }] }));
    expect(tooMuch).toMatch(new RegExp(`^Receiving 11 of "Basmati rice ${RUN}" exceeds the 10 still open on `));
    noId(tooMuch, rice);

    const rejected = await refusal(createGRN(store, { outletId: A, vendorId: vendor, poId: po.id, lines: [{ materialId: rice, qty: 5, rate: 40, damagedQty: 6 }] }));
    expect(rejected).toBe(`Rejected/damaged quantity cannot exceed the delivered quantity ("Basmati rice ${RUN}")`);
    noId(rejected, rice);
  });

  it("a unit with no conversion names the unit and the material, and says how to fix it", async () => {
    const msg = await refusal(createGRN(store, { outletId: A, vendorId: vendor, lines: [{ materialId: rice, qty: 2, rate: 40, unitId: box }] }));
    expect(msg).toBe(`The unit "box${RUN}" cannot be converted to the base unit of "Basmati rice ${RUN}": add a unit conversion for it, or enter the quantity in its base unit`);
    noId(msg, rice, box);
  });

  it("opening stock posted twice, and wastage above what is on hand, name the material", async () => {
    await recordOpeningStock(store, { outletId: A, lines: [{ materialId: chicken, qty: 3, rate: 200 }] });
    const changed = await refusal(recordOpeningStock(store, { outletId: A, lines: [{ materialId: chicken, qty: 4, rate: 200 }] }));
    expect(changed).toMatch(new RegExp(`^Opening stock for "Chicken ${RUN}" was already posted with different values`));
    noId(changed, chicken);

    const w = await createWastage(store, { outletId: A, reason: "SPOILAGE", lines: [{ materialId: chicken, qty: 5 }] });
    const over = await refusal(postWastage(store, w.id));
    expect(over).toBe(`Cannot waste 5 of "Chicken ${RUN}": only 3 on hand`);
    noId(over, chicken);
    // Refused without effect: still 3 kg on hand, nothing written off.
    const onHand = await prisma.inventoryLedger.aggregate({ where: { outletId: A, materialId: chicken }, _sum: { qty: true } });
    expect(Number(onHand._sum.qty)).toBe(3);
  });

  it("a material of another organization is never named (no cross-tenant disclosure)", async () => {
    expect(await materialName(prisma, sys, rice)).toBe(`"Basmati rice ${RUN}"`);
    expect(await materialName(prisma, sys, foreignMaterial)).toBe(UNKNOWN_MATERIAL);
    expect(await materialName(prisma, sys, "no-such-material")).toBe(UNKNOWN_MATERIAL);
    const msg = await refusal(createGRN(store, { outletId: A, vendorId: vendor, lines: [{ materialId: foreignMaterial, qty: 1, rate: 1 }] }));
    expect(msg).not.toContain("Secret recipe base");
    noId(msg, foreignMaterial);
  });
});
