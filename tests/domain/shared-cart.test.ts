/**
 * Roadmap G-18: the shared QR cart.
 *
 *  - started from one phone, read and changed from others at the same table, each change made on the version it read
 *    (a phone that is behind gets a conflict, never a silent overwrite);
 *  - reached only with that table's token and the cart's own code: another table, another restaurant or a made-up code
 *    finds nothing; an ended cart finds nothing;
 *  - ordering marks it ORDERED in the order's transaction: a second phone placing the same cart is refused and no
 *    second order exists; an ordered cart cannot be changed.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { systemContext } from "@/server/auth/context";
import { ConflictError, NotFoundError, ValidationError } from "@/server/db/scope";
import { createMenuItem } from "@/server/services/menu";
import { rotateTableQr } from "@/server/services/masterData";
import { placeGuestOrder } from "@/server/services/guestOrdering";
import { SHARED_CART_KEEP_MS, SHARED_CART_TTL_MS, createSharedCart, getSharedCart, purgeSharedCarts, updateSharedCart } from "@/server/services/sharedCart";

const RUN = Date.now().toString(36);
let orgId: string, outletId: string, token: string, token2: string, foreignToken: string, dosa: string, tea: string;
let seq = 0;
const key = () => `sc-${RUN}-${++seq}-abcdef`;

async function newTable(org: string, outlet: string, code: string) {
  const t = await prisma.restaurantTable.create({ data: { organizationId: org, outletId: outlet, code } });
  return (await rotateTableQr(systemContext(org, [outlet]), t.id)).qrToken!;
}

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `Shared ${RUN}` } })).id;
  outletId = (await prisma.outlet.create({ data: { organizationId: orgId, code: `SC${RUN}`.slice(0, 12), name: "Shared" } })).id;
  const sys = systemContext(orgId, [outletId]);
  await prisma.kitchenStation.create({ data: { organizationId: orgId, outletId, name: "KITCHEN", kind: "KITCHEN" } });
  dosa = (await createMenuItem(sys, { name: `Dosa ${RUN}`, price: 90, taxPct: 5, station: "KITCHEN" })).id;
  tea = (await createMenuItem(sys, { name: `Tea ${RUN}`, price: 20, taxPct: 5, station: "KITCHEN" })).id;
  token = await newTable(orgId, outletId, "T1");
  token2 = await newTable(orgId, outletId, "T2");
  const fOrg = (await prisma.organization.create({ data: { name: `Shared other ${RUN}` } })).id;
  const fOutlet = (await prisma.outlet.create({ data: { organizationId: fOrg, code: `SF${RUN}`.slice(0, 12), name: "Other" } })).id;
  foreignToken = await newTable(fOrg, fOutlet, "F1");
});
afterAll(async () => { await prisma.$disconnect(); });

describe("a shared cart", () => {
  it("is started from one phone and changed from another, each change on the version it read", async () => {
    const c = await createSharedCart(token, { items: [{ menuItemId: dosa, qty: 1 }] });
    expect(c.code).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(c).toMatchObject({ items: [{ menuItemId: dosa, qty: 1 }], version: 0, status: "OPEN" });
    expect(Date.parse(c.expiresAt) - Date.now()).toBeGreaterThan(SHARED_CART_TTL_MS - 60_000);
    const friend = await getSharedCart(token, c.code);
    const v1 = await updateSharedCart(token, c.code, { version: friend.version, items: [...friend.items, { menuItemId: tea, qty: 2 }] });
    expect(v1).toMatchObject({ version: 1, items: [{ menuItemId: dosa, qty: 1 }, { menuItemId: tea, qty: 2 }] });
    // The first phone is behind: it is told to read again, and nothing it sent is kept.
    await expect(updateSharedCart(token, c.code, { version: 0, items: [] })).rejects.toBeInstanceOf(ConflictError);
    expect((await getSharedCart(token, c.code)).items).toHaveLength(2);
  });

  it("is reached only with its own table's token and its code", async () => {
    const c = await createSharedCart(token, { items: [] });
    await expect(getSharedCart(token2, c.code)).rejects.toBeInstanceOf(NotFoundError);
    await expect(getSharedCart(foreignToken, c.code)).rejects.toBeInstanceOf(NotFoundError);
    await expect(getSharedCart(token, "A".repeat(22))).rejects.toBeInstanceOf(NotFoundError);
    await expect(getSharedCart(token, "short")).rejects.toBeInstanceOf(NotFoundError);
    await prisma.sharedCart.update({ where: { code: c.code }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await expect(getSharedCart(token, c.code)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("becomes one order: a second phone placing it is refused, and it cannot be changed after", async () => {
    const c = await createSharedCart(token, { items: [{ menuItemId: tea, qty: 3 }] });
    const items = (await getSharedCart(token, c.code)).items;
    const first = await placeGuestOrder(token, { items, paymentMethod: "ONLINE", sharedCartCode: c.code }, key());
    expect(await prisma.sharedCart.findUniqueOrThrow({ where: { code: c.code } })).toMatchObject({ status: "ORDERED", orderId: first.orderId });
    const before = await prisma.order.count({ where: { organizationId: orgId } });
    await expect(placeGuestOrder(token, { items, paymentMethod: "ONLINE", sharedCartCode: c.code }, key())).rejects.toBeInstanceOf(ValidationError);
    expect(await prisma.order.count({ where: { organizationId: orgId } })).toBe(before);
    await expect(updateSharedCart(token, c.code, { version: 0, items: [] })).rejects.toThrow(/already ordered/);
  });

  it("is deleted by housekeeping a day after it ended, not before", async () => {
    const old = await createSharedCart(token, { items: [] });
    const recent = await createSharedCart(token, { items: [] });
    await prisma.sharedCart.update({ where: { code: old.code }, data: { expiresAt: new Date(Date.now() - SHARED_CART_KEEP_MS - 60_000) } });
    await prisma.sharedCart.update({ where: { code: recent.code }, data: { expiresAt: new Date(Date.now() - 60_000) } });
    expect(await purgeSharedCarts(prisma)).toBeGreaterThanOrEqual(1);
    expect(await prisma.sharedCart.findUnique({ where: { code: old.code } })).toBeNull();
    expect(await prisma.sharedCart.findUnique({ where: { code: recent.code } })).not.toBeNull();
  });
});
