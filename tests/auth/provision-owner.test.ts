/**
 * Operator provisioning of an ADDITIONAL restaurant workspace (services/bootstrap.ts provisionOwner,
 * scripts/provision-owner.ts): a second organization, outlet and OWNER next to existing ones, with public sign-up
 * closed. Against the shared test database, which already holds other organizations.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { ZodError } from "zod";
import { prisma } from "@/server/db/client";
import { provisionOwner, NOT_INITIALIZED, ORGANIZATION_NAME_IN_USE, OWNER_EMAIL_IN_USE, type BootstrapInput } from "@/server/services/bootstrap";
import { buildAccessContext } from "@/server/auth/context";
import { assertOutletInOrg } from "@/server/db/outletGuard";
import { loginWithPassword } from "@/server/auth/login";
import { signupAvailability } from "@/server/auth/ownerSignup";
import { AuditAction } from "@/constants/enums";
import { ConflictError, ValidationError } from "@/server/db/scope";

const RUN = Date.now().toString(36);
const PASSWORD = "Provision#Strong2026";
let seq = 0;
const input = (over: Partial<BootstrapInput> = {}): BootstrapInput => {
  const n = ++seq;
  return {
    organizationName: `Second Restaurant ${RUN} ${n}`, outletName: "Main Outlet", outletCode: `SEC${n}`,
    ownerName: "Meera Iyer", ownerEmail: `Meera.${RUN}.${n}@second.example`, ownerPassword: PASSWORD, ...over,
  };
};

let existing: { orgId: string; outletId: string; ownerId: string };
const countsOf = async (organizationId: string) => ({
  outlets: await prisma.outlet.count({ where: { organizationId } }),
  users: await prisma.user.count({ where: { organizationId } }),
  memberships: await prisma.membership.count({ where: { organizationId } }),
  audits: await prisma.auditLog.count({ where: { organizationId } }),
});

beforeAll(async () => {
  // An existing workspace, as the demo would be.
  const org = await prisma.organization.create({ data: { name: `Existing Workspace ${RUN}` } });
  const outlet = await prisma.outlet.create({ data: { organizationId: org.id, code: "EXIST", name: "Existing Outlet" } });
  const owner = await prisma.user.create({ data: { organizationId: org.id, email: `existing-${RUN}@workspace.example`, name: "Existing Owner", passwordHash: "x" } });
  await prisma.membership.create({ data: { organizationId: org.id, userId: owner.id, outletId: null, role: "OWNER" } });
  existing = { orgId: org.id, outletId: outlet.id, ownerId: owner.id };
});
afterAll(async () => {
  await prisma.$disconnect();
});

describe("provisioning a second workspace", () => {
  it("creates exactly one organization, outlet, active owner, org-wide OWNER membership and an OWNER_PROVISION audit row; the existing workspace is untouched", async () => {
    const before = await countsOf(existing.orgId);
    const i = input();
    const r = await provisionOwner(prisma, i);
    expect(r.ownerEmail).toBe(i.ownerEmail.toLowerCase());

    const org = await prisma.organization.findUniqueOrThrow({ where: { id: r.organizationId } });
    expect(org).toMatchObject({ name: i.organizationName, currency: "INR", timezone: "Asia/Kolkata", setupCompleted: false });
    expect(await countsOf(r.organizationId)).toEqual({ outlets: 1, users: 1, memberships: 1, audits: 1 });
    expect(await prisma.outlet.findUniqueOrThrow({ where: { id: r.outletId } })).toMatchObject({ organizationId: r.organizationId, code: i.outletCode, name: "Main Outlet" });
    const owner = await prisma.user.findUniqueOrThrow({ where: { id: r.ownerId } });
    expect(owner).toMatchObject({ organizationId: r.organizationId, active: true, isSuperAdmin: false, emailVerifiedAt: null });
    expect(owner.passwordHash).not.toContain(PASSWORD);
    expect(await prisma.membership.findFirstOrThrow({ where: { userId: r.ownerId } })).toMatchObject({ organizationId: r.organizationId, role: "OWNER", outletId: null, active: true });

    const audit = await prisma.auditLog.findFirstOrThrow({ where: { organizationId: r.organizationId } });
    expect(audit).toMatchObject({ action: "OWNER_PROVISION", actorId: null, entityType: "Organization", entityId: r.organizationId });
    expect(JSON.parse(audit.after!)).toMatchObject({ outletId: r.outletId, ownerId: r.ownerId, ownerEmail: r.ownerEmail, source: "operator_cli" });
    expect(AuditAction.is("OWNER_PROVISION")).toBe(true);

    expect(await countsOf(existing.orgId)).toEqual(before);
  });

  it("works with public sign-up closed, and the new owner can sign in", async () => {
    const saved = process.env.RESTORA_SIGNUP_ENABLED;
    delete process.env.RESTORA_SIGNUP_ENABLED;
    try {
      expect(signupAvailability()).toBe("closed");
      const i = input();
      await provisionOwner(prisma, i);
      const login = await loginWithPassword(prisma, { email: i.ownerEmail.toUpperCase(), password: PASSWORD });
      expect(login.user.email).toBe(i.ownerEmail.toLowerCase());
      await expect(loginWithPassword(prisma, { email: i.ownerEmail, password: "Wrong#Password99" })).rejects.toThrow();
    } finally {
      if (saved === undefined) delete process.env.RESTORA_SIGNUP_ENABLED; else process.env.RESTORA_SIGNUP_ENABLED = saved;
    }
  });
});

describe("tenant isolation", () => {
  it("the new owner's access covers only the new organization and its outlet; the existing workspace's outlet is not found", async () => {
    const r = await provisionOwner(prisma, input());
    const ctx = await buildAccessContext(prisma, r.ownerId);
    expect(ctx).toMatchObject({ organizationId: r.organizationId, isOrgWide: true, isSuperAdmin: false });
    expect(ctx.outletIds).toEqual([r.outletId]);
    await expect(assertOutletInOrg(prisma, ctx, r.outletId)).resolves.toBeUndefined();
    await expect(assertOutletInOrg(prisma, ctx, existing.outletId)).rejects.toMatchObject({ status: expect.any(Number) });

    // And the reverse: the existing owner cannot reach the new outlet.
    const existingCtx = await buildAccessContext(prisma, existing.ownerId);
    expect(existingCtx.outletIds).not.toContain(r.outletId);
    await expect(assertOutletInOrg(prisma, existingCtx, r.outletId)).rejects.toMatchObject({ status: expect.any(Number) });
  });

  it("the input cannot choose ids, roles or another tenant (strict input: only names, code, email, password, time zone, currency)", async () => {
    const before = await countsOf(existing.orgId);
    const i = { ...input(), organizationId: existing.orgId, role: "SUPER_ADMIN", isSuperAdmin: true } as unknown as BootstrapInput;
    const r = await provisionOwner(prisma, i);
    expect(r.organizationId).not.toBe(existing.orgId);
    expect(await prisma.user.findUniqueOrThrow({ where: { id: r.ownerId } })).toMatchObject({ isSuperAdmin: false });
    expect(await prisma.membership.findFirstOrThrow({ where: { userId: r.ownerId } })).toMatchObject({ role: "OWNER", organizationId: r.organizationId });
    expect(await countsOf(existing.orgId)).toEqual(before);
  });
});

describe("refusals leave nothing behind", () => {
  it("an email already in use anywhere (any case) is refused", async () => {
    const orgs = await prisma.organization.count();
    for (const email of [`existing-${RUN}@workspace.example`, `EXISTING-${RUN}@Workspace.Example`]) {
      await expect(provisionOwner(prisma, input({ ownerEmail: email }))).rejects.toThrow(OWNER_EMAIL_IN_USE);
    }
    expect(await prisma.organization.count()).toBe(orgs);
  });

  it("an organization name already in use is refused, so a repeated run cannot duplicate a restaurant", async () => {
    const first = input();
    await provisionOwner(prisma, first);
    const orgs = await prisma.organization.count();
    await expect(provisionOwner(prisma, input({ organizationName: first.organizationName }))).rejects.toThrow(ORGANIZATION_NAME_IN_USE);
    await expect(provisionOwner(prisma, { ...first })).rejects.toBeInstanceOf(ConflictError);
    expect(await prisma.organization.count()).toBe(orgs);
  });

  it("a weak password is refused before anything is written; invalid code, time zone or currency fail validation", async () => {
    const orgs = await prisma.organization.count();
    await expect(provisionOwner(prisma, input({ ownerPassword: "short" }))).rejects.toBeInstanceOf(ValidationError);
    await expect(provisionOwner(prisma, input({ outletCode: "bad code!" }))).rejects.toBeInstanceOf(ZodError);
    await expect(provisionOwner(prisma, input({ timezone: "Mars/Olympus" }))).rejects.toBeInstanceOf(ZodError);
    await expect(provisionOwner(prisma, input({ currency: "rupees" }))).rejects.toBeInstanceOf(ZodError);
    expect(await prisma.organization.count()).toBe(orgs);
  });

  it("simultaneous runs with the same email create one workspace", async () => {
    const email = `race-${RUN}@second.example`;
    const results = await Promise.allSettled([provisionOwner(prisma, input({ ownerEmail: email })), provisionOwner(prisma, input({ ownerEmail: email }))]);
    expect(results.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(await prisma.user.count({ where: { email } })).toBe(1);
  });

  it("an empty database is refused: the first workspace is bootstrap:owner's", async () => {
    const emptyDb = { organization: { count: async () => 0, findFirst: async () => null }, user: { findUnique: async () => null } } as unknown as Parameters<typeof provisionOwner>[0];
    await expect(provisionOwner(emptyDb, input())).rejects.toThrow(NOT_INITIALIZED);
  });
});
