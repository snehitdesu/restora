/**
 * The demo seeds build fully configured restaurants (menu, tables, staff). Their
 * owners must land on the dashboard, not in onboarding: the seeded organization is
 * created with setupCompleted = true. A genuinely new organization still starts
 * not set up (column default false) and its owner is sent to /setup.
 *
 * Uses the real owner AccessContext (buildAccessContext from the seeded owner's
 * membership) and the real guard (setupRedirectFor). Nothing here writes the flag.
 * (prisma/seed.ts, which wipes the database, is covered by the browser suite:
 * e2e/auth.setup.ts signs its owner in on a fresh database and expects /dashboard.)
 */
import { describe, it, expect, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { buildAccessContext } from "@/server/auth/context";
import { setupRedirectFor } from "@/lib/auth/setupCheck";
import { seedCodersCafe } from "../../prisma/coders-cafe/seed";
import { seedDemoCafe, findDemoCafe } from "../../prisma/demo-cafe/seed";

const RUN = Date.now().toString(36);
afterAll(async () => { await prisma.$disconnect(); });

async function ownerRedirect(organizationId: string) {
  const owner = await prisma.membership.findFirstOrThrow({ where: { organizationId, role: "OWNER", outletId: null } });
  const ctx = await buildAccessContext(prisma, owner.userId);
  return setupRedirectFor(ctx, "/dashboard");
}

describe("seeded restaurants are set up; new organizations are not", () => {
  it("Coders' Cafe seed: owner reaches /dashboard", async () => {
    const cafe = await seedCodersCafe(prisma, { reset: true });
    expect((await prisma.organization.findUniqueOrThrow({ where: { id: cafe.organizationId } })).setupCompleted).toBe(true);
    expect(await ownerRedirect(cafe.organizationId)).toBeNull();
  });

  it("Demo Café seed: owner reaches /dashboard", async () => {
    const existing = await findDemoCafe(prisma);
    const r = existing ? { organizationId: existing.id } : await seedDemoCafe(prisma, { password: "seeded-setup-test-password" });
    expect((await prisma.organization.findUniqueOrThrow({ where: { id: r.organizationId } })).setupCompleted).toBe(true);
    expect(await ownerRedirect(r.organizationId)).toBeNull();
  });

  it("a new organization still starts in onboarding", async () => {
    const org = await prisma.organization.create({ data: { name: `Fresh Org ${RUN}` } });
    const user = await prisma.user.create({ data: { organizationId: org.id, email: `fresh-owner-${RUN}@example.test`, name: "Fresh Owner", passwordHash: "x" } });
    await prisma.membership.create({ data: { organizationId: org.id, userId: user.id, outletId: null, role: "OWNER" } });
    expect(org.setupCompleted).toBe(false);
    expect(await ownerRedirect(org.id)).toBe("/setup?next=%2Fdashboard");
  });
});
