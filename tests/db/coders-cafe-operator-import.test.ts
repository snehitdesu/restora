/**
 * Operator import of the Coders' Cafe data (services/codersCafeOperatorImport.ts, scripts/import-coders-cafe.ts):
 * only into the one workspace whose organization id, outlet id, owner email and exact name all agree; preview writes
 * nothing; the shared importer's guards hold; other tenants are never touched. Against the test database.
 */
import { describe, it, expect, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { operatorImportCodersCafe, OPERATOR_IMPORT_TX_TIMEOUT_MS } from "@/server/services/codersCafeOperatorImport";
import { DEFAULT_TX_TIMEOUT_MS } from "@/server/services/_workflow";
import { buildAccessContext } from "@/server/auth/context";
import type { PrismaClient } from "@prisma/client";
import { buildCodersCafePlan, importCodersCafeData } from "@/server/services/codersCafeData";
import * as review from "../../prisma/coders-cafe/source/review";

const RUN = Date.now().toString(36);
let seq = 0;
const plan = buildCodersCafePlan();
const LONG = 120_000;

async function workspace(tag: string, role = "OWNER") {
  const n = ++seq;
  const org = await prisma.organization.create({ data: { name: `Operator ${tag} ${RUN} ${n}` } });
  const outlet = await prisma.outlet.create({ data: { organizationId: org.id, code: `OP${n}${RUN}`.slice(0, 12), name: "Main" } });
  const owner = await prisma.user.create({ data: { organizationId: org.id, email: `op-${tag}-${RUN}-${n}@operator.test`, name: "Owner", passwordHash: "x" } });
  await prisma.membership.create({ data: { organizationId: org.id, userId: owner.id, outletId: role === "OWNER" ? null : outlet.id, role } });
  return { org, outlet, owner, input: { organizationId: org.id, outletId: outlet.id, ownerEmail: owner.email, confirmOrganizationName: org.name } };
}

async function contents(organizationId: string) {
  const [menuItems, materials, vendors, tables, openingStock, audits] = await Promise.all([
    prisma.menuItem.count({ where: { organizationId } }),
    prisma.material.count({ where: { organizationId } }),
    prisma.vendor.count({ where: { organizationId } }),
    prisma.restaurantTable.count({ where: { organizationId } }),
    prisma.inventoryLedger.count({ where: { organizationId, txnType: "OPENING_BALANCE" } }),
    prisma.auditLog.count({ where: { organizationId } }),
  ]);
  return { menuItems, materials, vendors, tables, openingStock, audits };
}

afterAll(async () => {
  await prisma.$disconnect();
});

describe("targeting: the four identifiers must name one workspace", () => {
  it("refuses a mismatch of any kind before reading or writing anything for the import", async () => {
    const cafe = await workspace("cafe");
    const other = await workspace("other");
    const before = { cafe: await contents(cafe.org.id), other: await contents(other.org.id) };
    const refusals: Array<[Partial<typeof cafe.input>, RegExp]> = [
      [{ confirmOrganizationName: cafe.org.name.toUpperCase() }, /does not match the organization's name exactly/],
      [{ confirmOrganizationName: "" }, /does not match/],
      [{ outletId: other.outlet.id }, /outlet is not in that organization/], // another tenant's outlet
      [{ ownerEmail: other.owner.email }, /not a user of that organization/], // another tenant's owner
      [{ organizationId: other.org.id }, /does not match/], // another tenant, cafe's name typed
      [{ organizationId: "missing-org" }, /No organization has that id/],
      [{ organizationId: "x'; drop" }, /organization id and outlet id exactly/],
    ];
    for (const [over, why] of refusals) {
      await expect(operatorImportCodersCafe(prisma, { ...cafe.input, ...over, apply: true }, true)).rejects.toThrow(why);
    }
    expect(await contents(cafe.org.id)).toEqual(before.cafe);
    expect(await contents(other.org.id)).toEqual(before.other);
  });

  it("needs an active organization-wide OWNER and an active outlet; never a build with the stand-in files", async () => {
    const manager = await workspace("mgr", "MANAGER");
    await expect(operatorImportCodersCafe(prisma, { ...manager.input, apply: true }, true)).rejects.toThrow(/not an active organization-wide owner/);
    const inactive = await workspace("inactive");
    await prisma.user.update({ where: { id: inactive.owner.id }, data: { active: false } });
    await expect(operatorImportCodersCafe(prisma, { ...inactive.input, apply: true }, true)).rejects.toThrow(/not active/);
    const closed = await workspace("closed");
    await prisma.outlet.update({ where: { id: closed.outlet.id }, data: { active: false } });
    await expect(operatorImportCodersCafe(prisma, { ...closed.input, apply: true }, true)).rejects.toThrow(/outlet is not active/);
    const real = await workspace("standin");
    await expect(operatorImportCodersCafe(prisma, { ...real.input, apply: true }, false)).rejects.toThrow(/stand-in Coders' Cafe files/);
    for (const w of [manager, inactive, closed, real]) expect((await contents(w.org.id)).menuItems).toBe(0);
  });
});

describe("preview and import", () => {
  it(
    "preview writes nothing; apply imports into that organization and outlet only, as its owner; a rerun creates nothing",
    async () => {
      const cafe = await workspace("apply");
      const bystander = await workspace("bystander");
      const bystanderBefore = await contents(bystander.org.id);

      const preview = await operatorImportCodersCafe(prisma, cafe.input, true);
      expect(preview).toMatchObject({ applied: false, mode: "import", canImport: true, target: { organizationId: cafe.org.id, outletId: cafe.outlet.id, ownerId: cafe.owner.id } });
      expect(preview.counts.menuItems.planned).toBe(plan.items.length);
      expect(await contents(cafe.org.id)).toEqual({ menuItems: 0, materials: 0, vendors: 0, tables: 0, openingStock: 0, audits: 0 });
      // The result carries counts and the target's names, never the dataset's values.
      const text = JSON.stringify(preview);
      for (const s of review.SUPPLIERS) {
        expect(text).not.toContain(s.gstin);
        expect(text).not.toContain(s.name);
      }

      const done = await operatorImportCodersCafe(prisma, { ...cafe.input, apply: true }, true);
      expect(done).toMatchObject({ applied: true, mode: "import" });
      const after = await contents(cafe.org.id);
      expect(after).toMatchObject({ menuItems: plan.items.length, materials: plan.materials.length, vendors: review.SUPPLIERS.length, tables: 10, openingStock: review.OPENING_STOCK.length });
      expect(new Set((await prisma.restaurantTable.findMany({ where: { organizationId: cafe.org.id }, select: { outletId: true } })).map((t) => t.outletId))).toEqual(new Set([cafe.outlet.id]));
      expect(await prisma.inventoryLedger.count({ where: { organizationId: cafe.org.id, outletId: { not: cafe.outlet.id } } })).toBe(0);
      // Every record's audit row names the café's owner; one summary row records the operator command.
      expect(await prisma.auditLog.count({ where: { organizationId: cafe.org.id, actorId: { not: cafe.owner.id } } })).toBe(0);
      expect(await prisma.auditLog.count({ where: { organizationId: cafe.org.id, actorId: null } })).toBe(1);
      expect(JSON.parse((await prisma.auditLog.findFirstOrThrow({ where: { organizationId: cafe.org.id, action: "IMPORT", entityType: "CodersCafeData" } })).after!)).toMatchObject({ source: "operator_cli", ownerId: cafe.owner.id });
      expect(await contents(bystander.org.id)).toEqual(bystanderBefore);

      const again = await operatorImportCodersCafe(prisma, { ...cafe.input, apply: true }, true);
      expect(again.mode).toBe("resume");
      expect((await contents(cafe.org.id)).menuItems).toBe(plan.items.length);
      expect((await contents(cafe.org.id)).openingStock).toBe(review.OPENING_STOCK.length);
    },
    LONG,
  );

  it("a workspace whose menu is not empty is refused by the shared importer and left exactly as it was", async () => {
    const busy = await workspace("busy");
    const cat = await prisma.menuCategory.create({ data: { organizationId: busy.org.id, name: "Their own", sortOrder: 0 } });
    await prisma.menuItem.create({ data: { organizationId: busy.org.id, categoryId: cat.id, name: "Their dish", price: 100 } });
    const before = await contents(busy.org.id);
    const preview = await operatorImportCodersCafe(prisma, busy.input, true);
    expect(preview.canImport).toBe(false);
    await expect(operatorImportCodersCafe(prisma, { ...busy.input, apply: true }, true)).rejects.toMatchObject({ name: "ConflictError" });
    expect(await contents(busy.org.id)).toEqual(before);
  });
});

describe("transaction time limit (remote operator runs)", () => {
  /** The shared client, recording the time limit of every transaction opened through it. */
  function recording(): { db: PrismaClient; timeouts: number[] } {
    const timeouts: number[] = [];
    const db = new Proxy(prisma, {
      get(target, prop, receiver) {
        if (prop === "$transaction") {
          return (fn: unknown, opts?: { timeout?: number }) => {
            if (typeof fn === "function") timeouts.push(opts?.timeout ?? -1);
            return (target.$transaction as (...a: unknown[]) => unknown).call(target, fn, opts);
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    }) as PrismaClient;
    return { db, timeouts };
  }

  it(
    "the operator import gives its transactions 5 minutes; the request paths keep the 20 s default",
    async () => {
      expect(OPERATOR_IMPORT_TX_TIMEOUT_MS).toBe(300_000);
      expect(DEFAULT_TX_TIMEOUT_MS).toBe(20_000);

      const op = await workspace("timeout-op");
      const a = recording();
      await operatorImportCodersCafe(a.db, { ...op.input, apply: true }, true);
      expect(a.timeouts.length).toBeGreaterThanOrEqual(2); // the core transaction and the opening stock
      expect(new Set(a.timeouts)).toEqual(new Set([OPERATOR_IMPORT_TX_TIMEOUT_MS]));
      expect((await contents(op.org.id)).menuItems).toBe(plan.items.length);

      // The same importer as the desktop first run / Menu screen / sign-up call it: the default limit.
      const desk = await workspace("timeout-default");
      const b = recording();
      await importCodersCafeData(await buildAccessContext(b.db, desk.owner.id), { outletId: desk.outlet.id }, b.db);
      expect(b.timeouts.length).toBeGreaterThanOrEqual(2);
      expect(new Set(b.timeouts)).toEqual(new Set([DEFAULT_TX_TIMEOUT_MS]));
    },
    LONG,
  );
});
