/**
 * V6 increment 8 against the real services (SQLite and PostgreSQL): bill and receipt templates.
 * docs/v6/RECEIPT_TEMPLATE_SPECIFICATION.md §5 items 5, 6 and 8 (the pure layout is tests/integrations/receipt-template).
 *  - saving makes version n + 1 and moves the active pointer; earlier versions are never changed; concurrent saves get
 *    distinct version numbers;
 *  - a receipt prints with the active template of its printer's roll (58 vs 80);
 *  - an invoice issued under version 1 reprints with version 1 after version 2 is saved; a new invoice uses version 2;
 *  - only settings.receipts (Owner / Admin) reads or saves; another organization's outlet is not found.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { systemContext, buildAccessContext } from "@/server/auth/context";
import { type AccessContext, ForbiddenError, NotFoundError, ValidationError } from "@/server/db/scope";
import { placeOrder } from "@/server/services/orders";
import { createPayment, verifyPayment } from "@/server/services/payment";
import { createPrinter, printReceipt } from "@/server/services/printing";
import { listTemplates, listTemplateVersions, saveTemplate } from "@/server/services/receiptTemplates";

const RUN = Date.now().toString(36);
let orgId: string, outlet: string, item: string, sys: AccessContext;
let printer80: string, printer58: string;

async function userCtx(role: string): Promise<AccessContext> {
  const u = await prisma.user.create({ data: { organizationId: orgId, email: `${role}-${RUN}-${Math.random().toString(36).slice(2, 6)}@tpl.test`, name: role, passwordHash: "x" } });
  await prisma.membership.create({ data: { organizationId: orgId, userId: u.id, outletId: role === "OWNER" ? null : outlet, role } });
  return buildAccessContext(prisma, u.id);
}
async function paidOrder() {
  const ctx = systemContext(orgId, [outlet]);
  const o = await placeOrder(ctx, { outletId: outlet, channel: "DINE_IN", submit: true, items: [{ menuItemId: item, qty: 2 }] } as Parameters<typeof placeOrder>[1]);
  const p = await createPayment(ctx, o.id, { method: "CASH", amount: Number(o.total) });
  await verifyPayment(ctx, p.id);
  return o.id;
}
const lastJob = async (printerId: string) => (await prisma.printJob.findFirstOrThrow({ where: { printerId }, orderBy: { createdAt: "desc" } })).content;

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `Templates ${RUN}` } })).id;
  outlet = (await prisma.outlet.create({ data: { organizationId: orgId, code: `TP${RUN}`, name: "Templates", address: "7 Road 12, Hyderabad", gstin: "36ABCDE1234F1Z1", invoiceSeries: "TPL" } })).id;
  sys = systemContext(orgId, [outlet]);
  item = (await prisma.menuItem.create({ data: { organizationId: orgId, name: "Masala Dosa", price: 120, taxPct: 5 } })).id;
  printer80 = (await createPrinter(sys, { outletId: outlet, name: "Counter 80", role: "RECEIPT", transport: "SIMULATED", width: 42, paperWidthMm: 80 })).id;
  printer58 = (await createPrinter(sys, { outletId: outlet, name: "Counter 58", role: "RECEIPT", transport: "SIMULATED", width: 32 })).id;
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("versions (§5.5)", () => {
  it("saving makes version n + 1, moves the active version and never changes an earlier one", async () => {
    const owner = await userCtx("OWNER");
    expect((await listTemplates(prisma, owner, outlet)).map((t) => [t.format, t.isDefault])).toEqual([["58", true], ["80", true], ["A4", true]]);
    const v1 = await saveTemplate(owner, { outletId: outlet, format: "80", config: { headerLines: ["Pure vegetarian"] } });
    const v2 = await saveTemplate(owner, { outletId: outlet, format: "80", config: { headerLines: ["Since 1987"], showPhone: false } });
    expect([v1.version, v2.version]).toEqual([1, 2]);
    const versions = await listTemplateVersions(prisma, owner, outlet, "80");
    expect(versions.map((v) => [v.version, v.active])).toEqual([[2, true], [1, false]]);
    expect(versions[1].config.headerLines).toEqual(["Pure vegetarian"]);
    const stored = await prisma.receiptTemplateVersion.findUniqueOrThrow({ where: { id: v1.versionId } });
    expect(JSON.parse(stored.config).headerLines).toEqual(["Pure vegetarian"]);
    expect((await listTemplates(prisma, owner, outlet)).find((t) => t.format === "80")).toMatchObject({ version: 2, isDefault: false });
  });

  it("concurrent saves get distinct version numbers", async () => {
    const owner = await userCtx("OWNER");
    const results = await Promise.allSettled([1, 2, 3].map((i) => saveTemplate(owner, { outletId: outlet, format: "A4", config: { footerLines: [`Footer ${i}`] } })));
    const ok = results.filter((r) => r.status === "fulfilled").map((r) => (r as PromiseFulfilledResult<{ version: number }>).value.version);
    expect(ok.length).toBeGreaterThanOrEqual(1);
    expect(new Set(ok).size).toBe(ok.length);
    const rows = await listTemplateVersions(prisma, owner, outlet, "A4");
    expect(new Set(rows.map((r) => r.version)).size).toBe(rows.length);
    expect(rows.filter((r) => r.active)).toHaveLength(1);
  });

  it("invalid configuration is refused and nothing is saved", async () => {
    const owner = await userCtx("OWNER");
    const before = await prisma.receiptTemplateVersion.count({ where: { organizationId: orgId } });
    await expect(saveTemplate(owner, { outletId: outlet, format: "58", config: { headerLines: ["\u001bp\u0000"] } })).rejects.toBeInstanceOf(ValidationError);
    await expect(saveTemplate(owner, { outletId: outlet, format: "58", config: { html: "<b>" } })).rejects.toBeInstanceOf(ValidationError);
    expect(await prisma.receiptTemplateVersion.count({ where: { organizationId: orgId } })).toBe(before);
  });
});

describe("printing with templates (§5.6)", () => {
  it("each printer uses the template of its own roll", async () => {
    const owner = await userCtx("OWNER");
    await saveTemplate(owner, { outletId: outlet, format: "58", config: { headerLines: ["Narrow roll header"] } });
    const order = await paidOrder();
    await printReceipt(sys, order, { printerId: printer58 });
    await printReceipt(sys, order, { printerId: printer80 });
    expect(await lastJob(printer58)).toContain("Narrow roll header");
    expect(await lastJob(printer80)).not.toContain("Narrow roll header");
  });

  it("an invoice issued under version n reprints with version n after a newer version is saved; a new invoice uses the newer", async () => {
    const owner = await userCtx("OWNER");
    await saveTemplate(owner, { outletId: outlet, format: "80", config: { headerLines: ["Header at issue"] } });
    const first = await paidOrder();
    expect((await prisma.taxInvoice.findFirstOrThrow({ where: { orderId: first } })).templateSnapshot).toBeTruthy();
    await printReceipt(sys, first, { printerId: printer80 });
    const original = await lastJob(printer80);
    expect(original).toContain("Header at issue");

    await saveTemplate(owner, { outletId: outlet, format: "80", config: { headerLines: ["Header changed later"] } });
    await printReceipt(sys, first, { printerId: printer80, reprint: true, reason: "Customer copy" });
    const reprint = await lastJob(printer80);
    expect(reprint).toContain("Header at issue");
    expect(reprint).not.toContain("Header changed later");
    expect(reprint.replace("*** REPRINT ***\n", "")).toBe(original);

    const second = await paidOrder();
    await printReceipt(sys, second, { printerId: printer80 });
    expect(await lastJob(printer80)).toContain("Header changed later");
  });
});

describe("who may change templates (§5.8)", () => {
  it("Manager and Cashier are refused; another organization's outlet is not found", async () => {
    for (const role of ["MANAGER", "CASHIER"]) {
      const ctx = await userCtx(role);
      await expect(listTemplates(prisma, ctx, outlet)).rejects.toBeInstanceOf(ForbiddenError);
      await expect(saveTemplate(ctx, { outletId: outlet, format: "80", config: {} })).rejects.toBeInstanceOf(ForbiddenError);
    }
    const otherOrg = (await prisma.organization.create({ data: { name: `Templates other ${RUN}` } })).id;
    const foreign = systemContext(otherOrg);
    await expect(listTemplates(prisma, foreign, outlet)).rejects.toBeInstanceOf(NotFoundError);
    await expect(saveTemplate(foreign, { outletId: outlet, format: "80", config: {} })).rejects.toBeInstanceOf(NotFoundError);
  });
});
