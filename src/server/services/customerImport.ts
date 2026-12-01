/**
 * Import a restaurant's existing customer list (name and phone). Two callers share the same rules:
 *  - the operator, for one workspace (Option A, decided 2026-11-25): scripts/import-customers.ts;
 *  - the restaurant itself, from the Customers screen (Option B, owner 2026-12-01): importCustomers, for anyone who may
 *    add customers (customer.manage), through POST /api/customers/import.
 *
 * Rules:
 *  - Name and mobile number only. Nobody is given any consent by being imported: marketing offers (WhatsApp, SMS, e-mail)
 *    still need each guest's own yes, given at the counter or by messaging the restaurant.
 *  - A number already on a customer of that workspace is skipped (never overwritten); a number repeated in the file is
 *    imported once. Both are reported.
 *  - Indian mobiles are stored the way the counter stores them (10 digits); other numbers in international form.
 *  - All or nothing: one transaction; a row that cannot be used refuses the whole file, naming its line.
 *  - Preview first: without `apply` nothing is written. Results carry counts and line numbers only, never a name or number.
 *  - Writes one audit row (IMPORT / Customer, source operator_cli).
 */
import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import { parseCSV, CsvParseError } from "@/domain/csv";
import { normalizePhone } from "@/integrations/messaging";
import { prisma } from "@/server/db/client";
import { assertCan } from "@/server/auth/rbac";
import { writeAudit } from "@/server/audit/log";
import { type AccessContext, ConflictError, NotFoundError, ValidationError } from "@/server/db/scope";
import { type Client, runInTx } from "@/server/services/_workflow";

export type ImportRow = { line: number; name: string; phone: string };
export type PlannedRow = ImportRow & { stored: string };
export type CustomerImportPlan = {
  toCreate: PlannedRow[];
  skippedExisting: number;
  skippedRepeated: number;
  problems: Array<{ line: number; reason: string }>;
};

/** The number as the counter stores it: 10 digits for an Indian mobile, E.164 otherwise. Null when unusable. */
export function storedPhone(raw: string): string | null {
  const e164 = normalizePhone(raw);
  if (!e164) return null;
  return e164.startsWith("+91") && e164.length === 13 ? e164.slice(3) : e164;
}

const NAME_KEYS = ["name", "customername", "customer", "guestname", "guest", "fullname"];
const PHONE_KEYS = ["phone", "phonenumber", "mobile", "mobilenumber", "contact", "contactnumber"];

/** Read the file: a header row with a name and a phone column (any spelling a spreadsheet would give). */
export function readCustomerRows(csv: string): { rows: ImportRow[]; problems: Array<{ line: number; reason: string }> } {
  let parsed;
  try {
    parsed = parseCSV(csv);
  } catch (e) {
    if (e instanceof CsvParseError) throw new ValidationError(e.message);
    throw e;
  }
  const nameKey = parsed.keys.find((k) => NAME_KEYS.includes(k));
  const phoneKey = parsed.keys.find((k) => PHONE_KEYS.includes(k));
  if (!nameKey || !phoneKey) throw new ValidationError('The first row must name the columns "Name" and "Phone Number"');
  const rows: ImportRow[] = [];
  const problems: Array<{ line: number; reason: string }> = [];
  for (const r of parsed.rows) {
    const name = (r.cells[nameKey] ?? "").replace(/\s+/g, " ").trim();
    const phone = (r.cells[phoneKey] ?? "").trim();
    if (!name && !phone) continue; // an empty line in a spreadsheet
    if (!name) { problems.push({ line: r.line, reason: "no name" }); continue; }
    if (name.length > 80) { problems.push({ line: r.line, reason: "name longer than 80 characters" }); continue; }
    rows.push({ line: r.line, name, phone });
  }
  return { rows, problems };
}

/** Decide, without touching the database, what would be created. `existing` = the workspace's current numbers. */
export function planCustomerImport(rows: ImportRow[], existing: ReadonlySet<string>): CustomerImportPlan {
  const plan: CustomerImportPlan = { toCreate: [], skippedExisting: 0, skippedRepeated: 0, problems: [] };
  const seen = new Set<string>();
  for (const r of rows) {
    const stored = storedPhone(r.phone);
    if (!stored) { plan.problems.push({ line: r.line, reason: "phone is not a valid mobile number" }); continue; }
    if (existing.has(stored)) { plan.skippedExisting++; continue; }
    if (seen.has(stored)) { plan.skippedRepeated++; continue; }
    seen.add(stored);
    plan.toCreate.push({ ...r, stored });
  }
  return plan;
}

export type CustomerImportInput = { organizationId: string; confirmOrganizationName: string; csv: string; apply?: boolean; actorId?: string | null };
export type CustomerImportResult = {
  applied: boolean;
  organizationName: string;
  rows: number;
  toCreate: number;
  skippedExisting: number;
  skippedRepeated: number;
  problems: Array<{ line: number; reason: string }>;
  created: number;
};

/** The operator entry point: checks the workspace, plans, and (with apply) writes everything or nothing. */
export async function importCustomersOperator(db: PrismaClient, input: CustomerImportInput): Promise<CustomerImportResult> {
  const org = await db.organization.findUnique({ where: { id: input.organizationId }, select: { id: true, name: true } });
  if (!org) throw new NotFoundError("No organization has that id");
  if (org.name !== input.confirmOrganizationName) throw new ConflictError("The confirmation does not match the organization's name exactly; nothing was done");
  const { rows, problems: readProblems } = readCustomerRows(input.csv);
  if (rows.length === 0 && readProblems.length === 0) throw new ValidationError("The file has no customers in it");
  const existingRows = await db.customer.findMany({ where: { organizationId: org.id, phone: { not: null } }, select: { phone: true } });
  const plan = planCustomerImport(rows, new Set(existingRows.map((c) => c.phone as string)));
  const problems = [...readProblems, ...plan.problems].sort((a, b) => a.line - b.line);
  const base = { organizationName: org.name, rows: rows.length, toCreate: plan.toCreate.length, skippedExisting: plan.skippedExisting, skippedRepeated: plan.skippedRepeated, problems };
  if (!input.apply) return { ...base, applied: false, created: 0 };
  if (problems.length) throw new ValidationError(`Nothing was written: ${problems.length} row(s) need fixing (lines ${problems.slice(0, 20).map((p) => p.line).join(", ")})`);
  await db.$transaction(async (tx) => {
    // Re-check inside the transaction: a number added since the preview is skipped, not duplicated. (No skipDuplicates:
    // it exists only on PostgreSQL. A number added in the instant between this check and the write fails the unique key,
    // rolls the whole import back, and the operator runs it again: nothing is written twice or half-written.)
    const now = new Set((await tx.customer.findMany({ where: { organizationId: org.id, phone: { in: plan.toCreate.map((r) => r.stored) } }, select: { phone: true } })).map((c) => c.phone as string));
    const fresh = plan.toCreate.filter((r) => !now.has(r.stored));
    for (let i = 0; i < fresh.length; i += 500) {
      await tx.customer.createMany({ data: fresh.slice(i, i + 500).map((r) => ({ organizationId: org.id, name: r.name, phone: r.stored })) });
    }
    await tx.auditLog.create({
      data: {
        organizationId: org.id, actorId: input.actorId ?? null, action: "IMPORT", entityType: "Customer", entityId: org.id,
        after: JSON.stringify({ source: "operator_cli", created: fresh.length, skippedExisting: plan.skippedExisting, skippedRepeated: plan.skippedRepeated, rows: rows.length }),
      },
    });
    base.toCreate = fresh.length;
  }, { timeout: 300_000, maxWait: 30_000 });
  return { ...base, applied: true, created: base.toCreate };
}

// ---------------------------------------------------------------- the Customers screen (Option B)

/** Rows in one file: the café's own list had 921. The API accepts bodies up to 1 MB. */
export const CUSTOMER_IMPORT_MAX_ROWS = 3000;
export const CUSTOMER_IMPORT_MAX_CHARS = 900_000;

/**
 * What the screen shows, in the same shape as the materials and vendors import (services/bulkImport.ts), so one dialog
 * serves all three. Rows to create and rows with a problem are listed by line with the name from the file. Numbers
 * already in the customer list are only counted, never listed by line: the full list is the Owner's (customer.export),
 * and a per-line answer would let anyone who may add a guest test a whole file of numbers against it.
 */
export type CustomerImportReport = {
  kind: "customers";
  committed: boolean;
  counts: { create: number; skip: number; error: number };
  rows: Array<{ line: number; label: string; action: "CREATE" | "ERROR"; message?: string }>;
  newCategories: string[];
  columns: { used: string[]; ignored: string[] };
  note: string | null;
};

const screenInput = z.object({
  csv: z.string().max(CUSTOMER_IMPORT_MAX_CHARS, "That file is too large. Split it into parts of a few thousand lines."),
  commit: z.boolean().optional(),
});

/** The numbers of the workspace's customers among `phones`, read in slices (a long IN list is split). */
async function existingPhones(db: Client, organizationId: string, phones: string[]): Promise<Set<string>> {
  const found = new Set<string>();
  for (let i = 0; i < phones.length; i += 500) {
    const part = phones.slice(i, i + 500);
    for (const c of await db.customer.findMany({ where: { organizationId, phone: { in: part } }, select: { phone: true } })) found.add(c.phone as string);
  }
  return found;
}

/** The file's columns: the two the import reads, and the rest (ignored, never an error). */
function columnsOf(csv: string): { used: string[]; ignored: string[] } {
  const { headers, keys } = parseCSV(csv);
  const reads = (k: string) => NAME_KEYS.includes(k) || PHONE_KEYS.includes(k);
  return { used: headers.filter((_, i) => reads(keys[i])), ignored: headers.filter((_, i) => !reads(keys[i])) };
}

const skippedNote = (plan: CustomerImportPlan) => {
  const n = plan.skippedExisting + plan.skippedRepeated;
  return n ? ` ${n} number(s) are already in your customer list or repeated in the file: they are left as they are.` : "";
};

/**
 * "Import customers" on the Customers screen. Checking (no `commit`) writes nothing. Importing is all or nothing: a file
 * with any row that cannot be used creates nobody and names the lines to fix. A number already in the list, or repeated
 * in the file, is skipped (never overwritten), so the same file can be sent twice. Nobody is given marketing consent.
 */
export async function importCustomers(ctx: AccessContext, input: z.input<typeof screenInput>, db: Client = prisma): Promise<CustomerImportReport> {
  const { csv, commit } = screenInput.parse(input);
  assertCan(ctx, "customer.manage");
  const { rows, problems: readProblems } = readCustomerRows(csv);
  if (rows.length === 0 && readProblems.length === 0) throw new ValidationError("The file has no customers in it");
  if (rows.length + readProblems.length > CUSTOMER_IMPORT_MAX_ROWS) throw new ValidationError(`A file can hold at most ${CUSTOMER_IMPORT_MAX_ROWS} customers. Split it into smaller files.`);
  const columns = columnsOf(csv);
  const candidates = [...new Set(rows.map((r) => storedPhone(r.phone)).filter((p): p is string => p !== null))];
  const nameAt = new Map(rows.map((r) => [r.line, r.name]));

  const build = (plan: CustomerImportPlan, committed: boolean, note: string): CustomerImportReport => {
    const problems = [...readProblems, ...plan.problems];
    const rowsOut = [
      ...plan.toCreate.map((r) => ({ line: r.line, label: r.name, action: "CREATE" as const })),
      ...problems.map((p) => ({ line: p.line, label: nameAt.get(p.line) ?? "", action: "ERROR" as const, message: p.reason })),
    ].sort((a, b) => a.line - b.line);
    return { kind: "customers", committed, counts: { create: plan.toCreate.length, skip: plan.skippedExisting + plan.skippedRepeated, error: problems.length }, rows: rowsOut, newCategories: [], columns, note };
  };

  if (!commit) {
    const plan = planCustomerImport(rows, await existingPhones(db, ctx.organizationId, candidates));
    if (readProblems.length + plan.problems.length) return build(plan, false, "Fix the lines marked as errors, then check the file again.");
    return build(plan, false, `Nothing has been saved yet. Import to add the customers marked Create.${skippedNote(plan)} Nobody is signed up for offers by being imported.`);
  }
  return runInTx(db, async (tx) => {
    // Planned again inside the transaction: a number added since the check is skipped, not duplicated.
    const plan = planCustomerImport(rows, await existingPhones(tx, ctx.organizationId, candidates));
    if (readProblems.length + plan.problems.length) return build(plan, false, "Nothing was imported: fix the lines marked as errors and try again.");
    if (!plan.toCreate.length) return build(plan, false, "Nothing to import: every number is already in your customer list.");
    for (let i = 0; i < plan.toCreate.length; i += 500) {
      await tx.customer.createMany({ data: plan.toCreate.slice(i, i + 500).map((r) => ({ organizationId: ctx.organizationId, name: r.name, phone: r.stored })) });
    }
    // Counts only: the audit trail never copies a guest list.
    await writeAudit(tx, ctx, { action: "CREATE", entityType: "BulkImport", entityId: randomUUID(), after: { kind: "customers", created: plan.toCreate.length, skippedExisting: plan.skippedExisting, skippedRepeated: plan.skippedRepeated, rows: rows.length } });
    return build(plan, true, `Imported ${plan.toCreate.length} customer(s).${skippedNote(plan)} Nobody is signed up for offers by being imported: ask each guest at the counter.`);
  });
}
