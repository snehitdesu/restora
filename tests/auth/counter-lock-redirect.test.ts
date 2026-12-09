/**
 * When a session ends on a shared counter (idle sign-out or Lock), every screen sends the browser to /login. On an
 * enrolled terminal where someone can use a PIN, /login forwards to the PIN lock screen instead
 * (staffPin.counterLockPath), so staff back from a break type a PIN, not an email and password.
 *
 * Rows are inserted directly: the enrolment and PIN-setting flows have their own suite (staff-pin.test.ts).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { hashToken } from "@/server/auth/session";
import { counterLockPath } from "@/server/auth/staffPin";

const RUN = Date.now().toString(36);
let orgId: string, outletA: string, outletB: string, ownerId: string;
const TOKEN_A = `counter-a-${RUN}`;
const TOKEN_B = `counter-b-${RUN}`;
const TOKEN_REVOKED = `counter-revoked-${RUN}`;

async function user(tag: string, role: string, outletId: string | null, pin?: { lockedUntil?: Date; disabledAt?: Date }) {
  const u = await prisma.user.create({ data: { organizationId: orgId, email: `${tag}-${RUN}@lock.test`, name: tag, passwordHash: "x" } });
  await prisma.membership.create({ data: { organizationId: orgId, userId: u.id, outletId, role } });
  if (pin) await prisma.staffPin.create({ data: { userId: u.id, organizationId: orgId, pinHash: "x", lockedUntil: pin.lockedUntil, disabledAt: pin.disabledAt } });
  return u.id;
}
const terminal = (outletId: string, token: string, revoked = false) =>
  prisma.terminal.create({ data: { organizationId: orgId, outletId, name: `T ${token}`, tokenHash: hashToken(token), enrolledById: ownerId, revokedAt: revoked ? new Date() : null } });

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `Lock ${RUN}`, timezone: "Asia/Kolkata" } })).id;
  outletA = (await prisma.outlet.create({ data: { organizationId: orgId, code: `LKA${RUN}`, name: "A", timezone: "Asia/Kolkata" } })).id;
  outletB = (await prisma.outlet.create({ data: { organizationId: orgId, code: `LKB${RUN}`, name: "B", timezone: "Asia/Kolkata" } })).id;
  ownerId = await user("owner", "OWNER", null);
  await user("cashier-a", "CASHIER", outletA, {});
  // Outlet B: one PIN locked out after failed guesses, one disabled. Nobody can use a PIN there right now.
  await user("cashier-b-locked", "CASHIER", outletB, { lockedUntil: new Date(Date.now() + 10 * 60_000) });
  await user("cashier-b-disabled", "CASHIER", outletB, { disabledAt: new Date() });
  await terminal(outletA, TOKEN_A);
  await terminal(outletB, TOKEN_B);
  await terminal(outletA, TOKEN_REVOKED, true);
});

afterAll(async () => { await prisma.$disconnect(); });

describe("counterLockPath", () => {
  it("an enrolled counter with a usable PIN resumes on the lock screen, keeping a safe return path", async () => {
    expect(await counterLockPath(prisma, TOKEN_A, "/pos")).toBe("/lock?next=%2Fpos");
    expect(await counterLockPath(prisma, TOKEN_A, undefined)).toBe("/lock");
  });

  it("an off-site return path is replaced by the default, never passed through", async () => {
    expect(await counterLockPath(prisma, TOKEN_A, "https://evil.example/x")).toBe("/lock?next=%2Fdashboard");
    expect(await counterLockPath(prisma, TOKEN_A, "//evil.example")).toBe("/lock?next=%2Fdashboard");
  });

  it("a browser that is not a terminal keeps the password form", async () => {
    expect(await counterLockPath(prisma, undefined, "/pos")).toBeNull();
    expect(await counterLockPath(prisma, `unknown-${RUN}`, "/pos")).toBeNull();
  });

  it("a revoked terminal keeps the password form", async () => {
    expect(await counterLockPath(prisma, TOKEN_REVOKED, "/pos")).toBeNull();
  });

  it("a terminal where nobody can use a PIN right now (locked out or disabled) keeps the password form", async () => {
    expect(await counterLockPath(prisma, TOKEN_B, "/pos")).toBeNull();
  });

  it("an organization-wide person's PIN counts at every outlet's counter", async () => {
    await prisma.staffPin.create({ data: { userId: ownerId, organizationId: orgId, pinHash: "x" } });
    expect(await counterLockPath(prisma, TOKEN_B, "/pos")).toBe("/lock?next=%2Fpos");
  });
});
