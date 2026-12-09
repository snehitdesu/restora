/**
 * Support diagnostics (services/supportDiagnostics.ts): a manager-level report of an outlet's printers, recent
 * failures, orders and pause state, with plain-language hints; refused to cashiers and other restaurants.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { prisma } from "@/server/db/client";
import { type AccessContext } from "@/server/db/scope";
import { supportDiagnostics, failedPrintCount } from "@/server/services/supportDiagnostics";

const RUN = Date.now().toString(36);
let orgId: string, outletId: string, otherOutletId: string, printerId: string;
const as = (role: string, org = orgId, outlet = outletId): AccessContext => ({ userId: `${role}-${RUN}`, organizationId: org, outletIds: [outlet], roles: [role], outletRoles: { [outlet]: [role] }, orgRoles: [], isOrgWide: false, isSuperAdmin: false });

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `Diag Org ${RUN}` } })).id;
  outletId = (await prisma.outlet.create({ data: { organizationId: orgId, code: `DG${RUN}`.slice(0, 12), name: "Diag Central" } })).id;
  const other = (await prisma.organization.create({ data: { name: `Diag Other ${RUN}` } })).id;
  otherOutletId = (await prisma.outlet.create({ data: { organizationId: other, code: `DO${RUN}`.slice(0, 12), name: "Diag Other" } })).id;
  printerId = (await prisma.printer.create({ data: { organizationId: orgId, outletId, name: "Counter", role: "RECEIPT", transport: "SIMULATED" } })).id;
});

describe("support diagnostics", () => {
  it("tells a manager what is set up and what to check first", async () => {
    const d = await supportDiagnostics(prisma, as("MANAGER"), outletId);
    expect(d.outlet).toMatchObject({ name: "Diag Central", guestOrderingPaused: false });
    expect(d.printers).toMatchObject({ active: 1, hasReceiptPrinter: true, hasKitchenPrinter: false, failedJobsLast7Days: 0 });
    expect(d.orders.lastOrderAt).toBeNull();
    expect(d.hints.join(" ")).toMatch(/never taken an order/);
  });

  it("reports failed print jobs with a trimmed error and a hint", async () => {
    await prisma.printJob.create({ data: { organizationId: orgId, outletId, printerId, kind: "RECEIPT", dedupeKey: `d-${RUN}`, status: "FAILED", attempts: 3, lastError: "connect ECONNREFUSED ".repeat(20), content: "x" } });
    const d = await supportDiagnostics(prisma, as("MANAGER"), outletId);
    expect(d.printers.failedJobsLast7Days).toBe(1);
    expect(d.printers.lastFailures[0].error!.length).toBeLessThanOrEqual(141);
    expect(d.hints.join(" ")).toMatch(/1 print job failed/);
  });

  it("notes a paused outlet so support does not chase the wrong thing", async () => {
    await prisma.outlet.update({ where: { id: outletId }, data: { onlineOrderingPaused: true } });
    try {
      const d = await supportDiagnostics(prisma, as("MANAGER"), outletId);
      expect(d.outlet?.guestOrderingPaused).toBe(true);
      expect(d.hints.join(" ")).toMatch(/paused/);
    } finally {
      await prisma.outlet.update({ where: { id: outletId }, data: { onlineOrderingPaused: false } });
    }
  });

  it("is refused to a cashier and cannot read another restaurant's outlet", async () => {
    await expect(supportDiagnostics(prisma, as("CASHIER"), outletId)).rejects.toThrow();
    await expect(supportDiagnostics(prisma, as("OWNER"), otherOutletId)).rejects.toThrow();
  });

  it("contains no secrets or personal data", async () => {
    const text = JSON.stringify(await supportDiagnostics(prisma, as("MANAGER"), outletId));
    expect(text).not.toMatch(/password|secret|token|@|\+91/i);
  });
});

describe("failed print count (dashboard)", () => {
  it("counts failed jobs since a time, for a manager only", async () => {
    const day = new Date(Date.now() - 24 * 3600_000);
    const before = await failedPrintCount(prisma, as("MANAGER"), outletId, day);
    await prisma.printJob.create({ data: { organizationId: orgId, outletId, printerId, kind: "KOT", dedupeKey: `c-${RUN}`, status: "FAILED", lastError: "x", content: "x" } });
    expect(await failedPrintCount(prisma, as("MANAGER"), outletId, day)).toBe(before + 1);
    expect(await failedPrintCount(prisma, as("MANAGER"), outletId, new Date(Date.now() + 3600_000))).toBe(0);
    await expect(failedPrintCount(prisma, as("CASHIER"), outletId, day)).rejects.toThrow();
  });
});
