/**
 * "Import customers" on the Customers screen (Option B, owner 2026-12-01; services/customerImport.ts importCustomers),
 * against the real service and database: a check writes nothing, an import is all or nothing, numbers already in the
 * list are skipped and never listed by line, nobody is given marketing consent, the audit row holds counts only, and only
 * someone who may add customers can import.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { ForbiddenError, ValidationError } from "@/server/db/scope";
import { CUSTOMER_IMPORT_MAX_ROWS, importCustomers } from "@/server/services/customerImport";
import { makeEnv, phone, type Env } from "./growthSupport";

let env: Env;
const customers = (orgId = env.orgId) => prisma.customer.count({ where: { organizationId: orgId } });

beforeAll(async () => {
  env = await makeEnv("Cim");
}, 60000);
afterAll(async () => { await prisma.$disconnect(); });

describe("checking a file", () => {
  it("writes nothing; lists the rows to add and the rows with a problem; numbers already in the list are only counted", async () => {
    const known = phone();
    await prisma.customer.create({ data: { organizationId: env.orgId, name: "Known Guest", phone: known } });
    const fresh = phone();
    const csv = ["Name,Phone Number,Birthday", `Asha Rao,${fresh},`, `Known Again,${known},`, `Asha Twice,${fresh},`, "Bad Number,555,", `,${phone()},`].join("\n");
    const before = await customers();
    const r = await importCustomers(env.manager, { csv });
    expect(r.committed).toBe(false);
    expect(r.counts).toEqual({ create: 1, skip: 2, error: 2 });
    expect(r.rows.map((x) => [x.line, x.action, x.label])).toEqual([[2, "CREATE", "Asha Rao"], [5, "ERROR", "Bad Number"], [6, "ERROR", ""]]);
    expect(r.rows.find((x) => x.line === 5)?.message).toMatch(/not a valid mobile/);
    expect(r.rows.find((x) => x.line === 6)?.message).toMatch(/no name/);
    // The known number's line is not named, and neither is its name: only the count says it was there.
    expect(JSON.stringify(r)).not.toContain("Known Again");
    expect(r.columns).toEqual({ used: ["Name", "Phone Number"], ignored: ["Birthday"] });
    expect(r.note).toMatch(/Fix the lines marked as errors/);
    expect(await customers()).toBe(before);
  });

  it("refuses an empty file, a file without the two columns, and a file over the row limit", async () => {
    await expect(importCustomers(env.manager, { csv: "Name,Phone\n" })).rejects.toThrow(ValidationError);
    await expect(importCustomers(env.manager, { csv: "Email\na@b.c\n" })).rejects.toThrow(/Name" and "Phone Number/);
    const big = ["Name,Phone", ...Array.from({ length: CUSTOMER_IMPORT_MAX_ROWS + 1 }, (_, i) => `G${i},${9100000000 + i}`)].join("\n");
    await expect(importCustomers(env.manager, { csv: big })).rejects.toThrow(/at most/);
  });
});

describe("importing", () => {
  it("a file with any bad line creates nobody", async () => {
    const before = await customers();
    const r = await importCustomers(env.manager, { csv: `Name,Phone\nGood Guest,${phone()}\nBad Guest,12\n`, commit: true });
    expect(r.committed).toBe(false);
    expect(r.note).toMatch(/Nothing was imported/);
    expect(await customers()).toBe(before);
  });

  it("adds the new numbers as the counter stores them, gives nobody consent, and records counts only; a repeat adds nothing", async () => {
    const a = phone();
    const b = phone();
    const csv = `Mobile,Customer Name\n+91 ${a.slice(0, 5)} ${a.slice(5)},Ravi Kumar\n${b},Meena S\n`;
    const r = await importCustomers(env.manager, { csv, commit: true });
    expect(r.committed).toBe(true);
    expect(r.counts.create).toBe(2);
    expect(r.note).toMatch(/Imported 2 customer/);
    const made = await prisma.customer.findMany({ where: { organizationId: env.orgId, phone: { in: [a, b] } }, orderBy: { name: "asc" } });
    expect(made.map((c) => [c.name, c.phone])).toEqual([["Meena S", b], ["Ravi Kumar", a]]);
    expect(await prisma.customerConsent.count({ where: { customerId: { in: made.map((c) => c.id) } } })).toBe(0);
    const audit = await prisma.auditLog.findFirst({ where: { organizationId: env.orgId, entityType: "BulkImport" }, orderBy: { createdAt: "desc" } });
    expect(JSON.parse(String(audit?.after))).toMatchObject({ kind: "customers", created: 2 });
    expect(String(audit?.after)).not.toMatch(/Ravi|Meena|\d{10}/);

    const again = await importCustomers(env.manager, { csv, commit: true });
    expect(again.committed).toBe(false);
    expect(again.counts).toMatchObject({ create: 0, skip: 2 });
    expect(again.note).toMatch(/Nothing to import/);
  });

  it("another restaurant's customers do not count as already there", async () => {
    const shared = phone();
    await prisma.customer.create({ data: { organizationId: (await prisma.outlet.findFirstOrThrow({ where: { id: env.foreign.outletIds[0] } })).organizationId, name: "Theirs", phone: shared } });
    const r = await importCustomers(env.manager, { csv: `Name,Phone\nOurs,${shared}\n` });
    expect(r.counts).toEqual({ create: 1, skip: 0, error: 0 });
  });
});

describe("who may import", () => {
  it("anyone who may add customers (manager, owner); not the kitchen", async () => {
    const csv = `Name,Phone\nSomeone,${phone()}\n`;
    await expect(importCustomers(env.owner, { csv })).resolves.toMatchObject({ committed: false });
    await expect(importCustomers(env.kitchen, { csv })).rejects.toThrow(ForbiddenError);
  });
});
