/**
 * Outlet UPI id (Scan to pay on the proforma bill) and FSSAI number (Owner request 2026-11-22). Both are structural:
 * the UPI id decides whose account guests pay into, so a Manager cannot change it.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { ZodError } from "zod";
import { prisma } from "@/server/db/client";
import { contextFromMemberships } from "@/server/auth/context";
import { updateOutlet, UPI_VPA_RE } from "@/server/services/masterData";
import { ForbiddenError } from "@/server/db/scope";

const RUN = Date.now().toString(36);
let orgId: string, A: string;
const as = (role: string, outletId: string | null) => contextFromMemberships({ id: "u", organizationId: orgId, isSuperAdmin: false }, [{ role, outletId }], [{ id: A, active: true }]);

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `Bill id ${RUN}` } })).id;
  A = (await prisma.outlet.create({ data: { organizationId: orgId, code: `BI${RUN}`, name: "A" } })).id;
});
afterAll(async () => { await prisma.$disconnect(); });

describe("UPI id and FSSAI number", () => {
  it("UPI ids look like name@bank", () => {
    for (const ok of ["cafe@okaxis", "puzzle.bistro@ybl", "9876543210@paytm", "a_b-c@icici"]) expect(UPI_VPA_RE.test(ok), ok).toBe(true);
    for (const bad of ["cafe", "@okaxis", "cafe@", "ca fe@ok", "cafe@ok axis", "cafe@1bank", "x@y"]) expect(UPI_VPA_RE.test(bad), bad).toBe(false);
  });

  it("the Owner sets both; they are trimmed and audited", async () => {
    const r = await updateOutlet(as("OWNER", null), A, { upiVpa: " puzzle@okaxis ", fssaiNo: "10124001000452" });
    expect(r.upiVpa).toBe("puzzle@okaxis");
    expect(r.fssaiNo).toBe("10124001000452");
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { organizationId: orgId, entityType: "Outlet", entityId: A }, orderBy: { createdAt: "desc" } });
    expect(JSON.parse(audit.before!)).toMatchObject({ upiVpa: null, fssaiNo: null });
    expect(JSON.parse(audit.after!)).toMatchObject({ upiVpa: "puzzle@okaxis", fssaiNo: "10124001000452" });
  });

  it("an Admin may change them; an outlet Manager may not (guests pay into the UPI id)", async () => {
    await expect(updateOutlet(as("MANAGER", A), A, { upiVpa: "manager@okaxis" })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(updateOutlet(as("MANAGER", A), A, { fssaiNo: "11111111111111" })).rejects.toBeInstanceOf(ForbiddenError);
    expect((await prisma.outlet.findUniqueOrThrow({ where: { id: A } })).upiVpa).toBe("puzzle@okaxis");
    expect((await updateOutlet(as("ADMIN", null), A, { upiVpa: "admin@okaxis" })).upiVpa).toBe("admin@okaxis");
    // A Manager's ordinary edit still works.
    expect((await updateOutlet(as("MANAGER", A), A, { phone: "9999999999" })).phone).toBe("9999999999");
  });

  it("bad formats are refused and change nothing", async () => {
    await expect(updateOutlet(as("OWNER", null), A, { upiVpa: "not-a-upi-id" })).rejects.toBeInstanceOf(ZodError);
    await expect(updateOutlet(as("OWNER", null), A, { fssaiNo: "12345" })).rejects.toBeInstanceOf(ZodError);
    await expect(updateOutlet(as("OWNER", null), A, { fssaiNo: "1234567890123A" })).rejects.toBeInstanceOf(ZodError);
    expect((await prisma.outlet.findUniqueOrThrow({ where: { id: A } })).fssaiNo).toBe("10124001000452");
  });

  it("an empty value clears them (no QR, no FSSAI line)", async () => {
    const r = await updateOutlet(as("OWNER", null), A, { upiVpa: "", fssaiNo: "" });
    expect(r.upiVpa).toBeNull();
    expect(r.fssaiNo).toBeNull();
  });
});
