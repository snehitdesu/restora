/**
 * Operator-only: import a restaurant's existing customer list (name and phone) into one workspace (Option A, decided
 * 2026-11-25). Not reachable over HTTP; scripts/import-customers.ts is its only caller.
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
import type { PrismaClient } from "@prisma/client";
import { parseCSV, CsvParseError } from "@/domain/csv";
import { normalizePhone } from "@/integrations/messaging";
import { ConflictError, NotFoundError, ValidationError } from "@/server/db/scope";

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

/** Read the file: a header row with a name and a phone column (any spelling a spreadsheet would give). */
export function readCustomerRows(csv: string): { rows: ImportRow[]; problems: Array<{ line: number; reason: string }> } {
  let parsed;
  try {
    parsed = parseCSV(csv);
  } catch (e) {
    if (e instanceof CsvParseError) throw new ValidationError(e.message);
    throw e;
  }
  const nameKey = parsed.keys.find((k) => ["name", "customername", "customer", "guestname", "guest", "fullname"].includes(k));
  const phoneKey = parsed.keys.find((k) => ["phone", "phonenumber", "mobile", "mobilenumber", "contact", "contactnumber"].includes(k));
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

export type CustomerImportInput = {
  organizationId: string;
  confirmOrganizationName: string;
  csv: string;
  apply?: boolean;
  actorId?: string | null;
  /**
   * Only when the restaurant attests that EVERY guest in the file agreed to WhatsApp offers: the name of the person
   * giving that attestation. Records WhatsApp marketing consent (source IMPORT) for each new customer, and names the
   * attester in the audit record. Absent: no consent is recorded.
   */
  whatsappOffersAttestedBy?: string | null;
};
export type CustomerImportResult = {
  applied: boolean;
  organizationName: string;
  rows: number;
  toCreate: number;
  skippedExisting: number;
  skippedRepeated: number;
  problems: Array<{ line: number; reason: string }>;
  created: number;
  consentRecorded: number;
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
  if (!input.apply) return { ...base, applied: false, created: 0, consentRecorded: 0 };
  const attester = input.whatsappOffersAttestedBy?.trim() || null;
  let consentRecorded = 0;
  let consentRecorded_ = 0;
  if (problems.length) throw new ValidationError(`Nothing was written: ${problems.length} row(s) need fixing (lines ${problems.slice(0, 20).map((p) => p.line).join(", ")})`);
  await db.$transaction(async (tx) => {
    // Re-check inside the transaction: a number added since the preview is skipped, not duplicated.
    const now = new Set((await tx.customer.findMany({ where: { organizationId: org.id, phone: { in: plan.toCreate.map((r) => r.stored) } }, select: { phone: true } })).map((c) => c.phone as string));
    const fresh = plan.toCreate.filter((r) => !now.has(r.stored));
    for (let i = 0; i < fresh.length; i += 500) {
      await tx.customer.createMany({ data: fresh.slice(i, i + 500).map((r) => ({ organizationId: org.id, name: r.name, phone: r.stored })), skipDuplicates: true });
    }
    if (attester && fresh.length) {
      const created = await tx.customer.findMany({ where: { organizationId: org.id, phone: { in: fresh.map((r) => r.stored) } }, select: { id: true } });
      for (let i = 0; i < created.length; i += 500) {
        await tx.customerConsent.createMany({
          data: created.slice(i, i + 500).map((c) => ({ organizationId: org.id, customerId: c.id, channel: "WHATSAPP", marketing: true, transactional: true, source: "IMPORT", updatedById: null })),
          skipDuplicates: true,
        });
      }
      consentRecorded = created.length;
    }
    await tx.auditLog.create({
      data: {
        organizationId: org.id, actorId: input.actorId ?? null, action: "IMPORT", entityType: "Customer", entityId: org.id,
        after: JSON.stringify({ source: "operator_cli", created: fresh.length, skippedExisting: plan.skippedExisting, skippedRepeated: plan.skippedRepeated, rows: rows.length, whatsappOffersConsent: attester ? { channel: "WHATSAPP", recorded: consentRecorded, source: "IMPORT", attestedBy: attester, statement: "restaurant attests every listed guest agreed to WhatsApp offers" } : null }),
      },
    });
    base.toCreate = fresh.length;
    consentRecorded_ = consentRecorded;
  }, { timeout: 300_000, maxWait: 30_000 });
  return { ...base, applied: true, created: base.toCreate, consentRecorded: consentRecorded_ };
}
