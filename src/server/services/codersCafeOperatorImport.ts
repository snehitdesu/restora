/**
 * Operator-only: the Coders' Cafe data into the Coders' Cafe workspace, and nowhere else.
 *
 * The real Coders' Cafe files (prisma/coders-cafe/: recipes, purchase prices, stock count, suppliers with GSTINs and a
 * trader's contacts) never go into the hosted (Antideploy) build: its upload carries invented stand-ins, so neither the
 * hosted Menu screen nor sign-up can offer them. Once the café's workspace exists on the hosted database (created by
 * sign-up or provisioning, with no menu yet), an operator runs scripts/import-coders-cafe.ts from a trusted checkout that
 * has the real files, against that database. That script is the only caller of this module; there is no HTTP route.
 *
 * Targeting: the operator names the organization id, the outlet id and the owner's email, and types the organization's
 * exact name. All four must agree in the database before anything is read for the import:
 *  - the organization exists and its name is exactly the confirmation;
 *  - the outlet belongs to that organization and is active;
 *  - the email belongs to an active user of that organization (not a super admin) with an active organization-wide
 *    OWNER membership there.
 * The import then runs through the shared importer (services/codersCafeData.ts, the same one RESTORA Desktop's first run
 * uses) with that owner's own access context, built from the database: every row it writes carries that organization's
 * id, its tables and opening stock go to that outlet, and its audit rows name that owner. The importer's own safeguards
 * stay in force: it refuses a menu that is not empty or any conflicting record before writing (one transaction for the
 * menu / recipe / supplier / table part), and a second run creates nothing (opening stock is replay-safe).
 *
 * Without `apply` nothing is written: the result is the importer's preview (counts only). The result never carries
 * the dataset's values, only counts and the target's names.
 */
import type { PrismaClient } from "@prisma/client";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/server/db/scope";
import { buildAccessContext } from "@/server/auth/context";
import { codersCafeDataBundled, conflictsOf, IMPORT_KINDS, importCodersCafeData, previewCodersCafeImport, type ImportKind } from "@/server/services/codersCafeData";

export type OperatorImportInput = { organizationId: string; outletId: string; ownerEmail: string; confirmOrganizationName: string; apply?: boolean };

export type OperatorImportResult = {
  applied: boolean;
  target: { organizationId: string; organizationName: string; outletId: string; outletName: string; ownerId: string };
  /** "import": the data would go in / went in now; "resume": it was imported earlier, only opening stock can still be posted. */
  mode: "import" | "resume";
  /** Per kind of record: planned / created / skipped and how many conflicts or failures (never their text). */
  counts: Record<ImportKind, { planned: number; created: number; skipped: number; conflicts: number; failed: number }>;
  canImport: boolean;
};

const ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * The operator runs this from their own computer against the hosted database (Antideploy: Singapore), so the import's
 * transactions get 5 minutes instead of the 20 s every request path uses. Measured 2026-11-24 from the operator's PC:
 * ~230 statements at ~100 ms each (~23 s) and ~1 MB of parameters at ~17 KB/s upload (~60 s); the first run timed out
 * at 20 s and rolled back completely. Still one all-or-nothing transaction.
 */
export const OPERATOR_IMPORT_TX_TIMEOUT_MS = 300_000;

/** Checks that the four identifiers name one Coders' Cafe workspace, then previews or applies the import. */
export async function operatorImportCodersCafe(db: PrismaClient, input: OperatorImportInput, bundled: boolean = codersCafeDataBundled()): Promise<OperatorImportResult> {
  if (!bundled) throw new ValidationError("This checkout has the stand-in Coders' Cafe files, not the real ones: run the import from a trusted checkout that has prisma/coders-cafe/");
  const organizationId = input.organizationId?.trim() ?? "";
  const outletId = input.outletId?.trim() ?? "";
  const ownerEmail = input.ownerEmail?.trim().toLowerCase() ?? "";
  if (!ID.test(organizationId) || !ID.test(outletId)) throw new ValidationError("Give the organization id and outlet id exactly");
  if (!ownerEmail.includes("@")) throw new ValidationError("Give the owner's email address");

  const org = await db.organization.findUnique({ where: { id: organizationId }, select: { id: true, name: true } });
  if (!org) throw new NotFoundError("No organization has that id");
  if (org.name !== input.confirmOrganizationName) throw new ValidationError("The confirmation does not match the organization's name exactly; nothing was done");
  const outlet = await db.outlet.findFirst({ where: { id: outletId, organizationId: org.id }, select: { id: true, name: true, active: true } });
  if (!outlet) throw new NotFoundError("That outlet is not in that organization");
  if (!outlet.active) throw new ConflictError("That outlet is not active");
  // tenant-scope: the owner is looked up by their globally unique email, then required to belong to this organization
  const owner = await db.user.findUnique({ where: { email: ownerEmail }, select: { id: true, organizationId: true, active: true, isSuperAdmin: true } });
  if (!owner || owner.organizationId !== org.id) throw new NotFoundError("That email is not a user of that organization");
  if (!owner.active) throw new ConflictError("That owner's account is not active");
  if (owner.isSuperAdmin) throw new ForbiddenError("Use the organization's own owner, not a super admin");
  const ownership = await db.membership.findFirst({ where: { organizationId: org.id, userId: owner.id, role: "OWNER", outletId: null, active: true }, select: { id: true } });
  if (!ownership) throw new ForbiddenError("That user is not an active organization-wide owner of that organization");

  const ctx = await buildAccessContext(db, owner.id);
  if (ctx.organizationId !== org.id) throw new ForbiddenError("The owner's access does not match the organization");
  const target = { organizationId: org.id, organizationName: org.name, outletId: outlet.id, outletName: outlet.name, ownerId: owner.id };

  if (!input.apply) {
    const preview = await previewCodersCafeImport(ctx, { outletId: outlet.id }, db);
    return { applied: false, target, mode: preview.mode, counts: countsOf(preview.records), canImport: preview.canImport };
  }
  const done = await importCodersCafeData(ctx, { outletId: outlet.id }, db, undefined, { timeoutMs: OPERATOR_IMPORT_TX_TIMEOUT_MS });
  await db.auditLog.create({
    data: {
      organizationId: org.id, outletId: outlet.id, actorId: null, action: "IMPORT", entityType: "CodersCafeData", entityId: org.id,
      after: JSON.stringify({ source: "operator_cli", ownerId: owner.id, mode: done.report.mode, menuItems: done.menuItems, openingStock: done.openingStock, conflicts: conflictsOf(done.report.records).length }),
    },
  });
  return { applied: true, target, mode: done.report.mode, counts: countsOf(done.report.records), canImport: true };
}

function countsOf(records: Parameters<typeof conflictsOf>[0]): OperatorImportResult["counts"] {
  return Object.fromEntries(
    IMPORT_KINDS.map((k) => [k, { planned: records[k].planned, created: records[k].created, skipped: records[k].skipped, conflicts: records[k].conflicts.length, failed: records[k].failed.length }]),
  ) as OperatorImportResult["counts"];
}
