/**
 * The start-of-shift "sold out now" board (services/soldOutBoard.ts): items sold out everywhere or at this outlet,
 * not items hidden from the menu, nothing from another outlet or restaurant; needs menu.availability.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { prisma } from "@/server/db/client";
import { type AccessContext } from "@/server/db/scope";
import { soldOutNow } from "@/server/services/soldOutBoard";

const RUN = Date.now().toString(36);
let orgId: string, outletId: string, otherOutletId: string, foreignOutletId: string;
const as = (role: string, org = orgId, outlet = outletId): AccessContext => ({ userId: `${role}-${RUN}`, organizationId: org, outletIds: [outlet], roles: [role], outletRoles: { [outlet]: [role] }, orgRoles: [], isOrgWide: false, isSuperAdmin: false });
const item = (org: string, name: string, extra: Record<string, unknown> = {}) => prisma.menuItem.create({ data: { organizationId: org, name: `${name} ${RUN}`, price: 50, station: "KITCHEN", ...extra } });

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `Board Org ${RUN}` } })).id;
  outletId = (await prisma.outlet.create({ data: { organizationId: orgId, code: `BA${RUN}`.slice(0, 12), name: "Board A" } })).id;
  otherOutletId = (await prisma.outlet.create({ data: { organizationId: orgId, code: `BB${RUN}`.slice(0, 12), name: "Board B" } })).id;
  const foreign = (await prisma.organization.create({ data: { name: `Board Other ${RUN}` } })).id;
  foreignOutletId = (await prisma.outlet.create({ data: { organizationId: foreign, code: `BF${RUN}`.slice(0, 12), name: "Board F" } })).id;

  await item(orgId, "Everywhere", { soldOut: true });
  const here = await item(orgId, "Only here");
  await prisma.outletMenuItem.create({ data: { organizationId: orgId, outletId, menuItemId: here.id, soldOut: true } });
  const there = await item(orgId, "Only there");
  await prisma.outletMenuItem.create({ data: { organizationId: orgId, outletId: otherOutletId, menuItemId: there.id, soldOut: true } });
  await item(orgId, "Hidden", { soldOut: true, active: false });
  await item(orgId, "Available");
  await item(foreign, "Foreign", { soldOut: true });
});

describe("sold out board", () => {
  it("lists items sold out everywhere or at this outlet, and nothing else", async () => {
    const r = await soldOutNow(prisma, as("MANAGER"), outletId);
    expect(r.count).toBe(2);
    expect(r.names.sort()).toEqual([`Everywhere ${RUN}`, `Only here ${RUN}`].sort());
    expect(r.more).toBe(0);
  });

  it("shows another outlet's own sold-out item there, not here", async () => {
    const r = await soldOutNow(prisma, as("MANAGER", orgId, otherOutletId), otherOutletId);
    expect(r.names).toContain(`Only there ${RUN}`);
    expect(r.names).not.toContain(`Only here ${RUN}`);
  });

  it("is refused without menu.availability and cannot read another restaurant", async () => {
    await expect(soldOutNow(prisma, as("CASHIER"), outletId)).rejects.toThrow();
    await expect(soldOutNow(prisma, as("OWNER"), foreignOutletId)).rejects.toThrow();
  });
});
