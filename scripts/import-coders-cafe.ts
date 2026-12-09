/**
 * Operator command: import the real Coders' Cafe data into the Coders' Cafe workspace on a hosted (PostgreSQL)
 * database, from a trusted checkout that has the real prisma/coders-cafe/ files. The hosted build never carries them.
 * Rules and targeting: src/server/services/codersCafeOperatorImport.ts.
 *
 *   IMPORT_ORGANIZATION_ID  the Coders' Cafe organization's id
 *   IMPORT_OUTLET_ID        its outlet that receives the tables and the opening stock
 *   IMPORT_OWNER_EMAIL      its owner's sign-in email (an active organization-wide OWNER there)
 *   DATABASE_URL            the hosted database (written to a local file by the host's tooling; never printed).
 *                           DIRECT_DATABASE_URL, when set, is used instead; a Neon pooled URL is switched to its
 *                           direct endpoint, as the migration step does.
 *
 *   npx tsx scripts/import-coders-cafe.ts            preview: checks the target, writes nothing, prints counts
 *   npx tsx scripts/import-coders-cafe.ts --apply    the import, after typing the organization's exact name
 *
 * Prints ids, the organization / outlet names and counts only: never the URL, and none of the dataset's values.
 * Run it with the PostgreSQL Prisma client generated (PRISMA_CLIENT=postgresql node scripts/prisma-generate-for-target.mjs).
 */
import { PrismaClient } from "@prisma/client";
import { createInterface } from "node:readline/promises";
import { directDatabaseUrl } from "./hosted-migrate.mjs";
import { operatorImportCodersCafe, type OperatorImportResult } from "@/server/services/codersCafeOperatorImport";

const REQUIRED = ["IMPORT_ORGANIZATION_ID", "IMPORT_OUTLET_ID", "IMPORT_OWNER_EMAIL"] as const;

function fail(code: number, message: string): never {
  process.stderr.write("import-coders-cafe: " + message + "\n");
  process.exit(code);
}

function print(r: OperatorImportResult): void {
  const t = r.target;
  process.stdout.write(
    `Organization ${t.organizationName} (${t.organizationId}), outlet ${t.outletName} (${t.outletId}), owner ${t.ownerId}\n` +
    `Mode: ${r.mode}${r.applied ? ", applied" : ", preview only (nothing written)"}; can import: ${r.canImport ? "yes" : "no"}\n`,
  );
  for (const [kind, c] of Object.entries(r.counts)) {
    process.stdout.write(`  ${kind.padEnd(18)} planned ${c.planned}  created ${c.created}  skipped ${c.skipped}  conflicts ${c.conflicts}  failed ${c.failed}\n`);
  }
}

async function main(): Promise<void> {
  const apply = process.argv.includes("--apply");
  const missing = REQUIRED.filter((k) => !process.env[k]?.trim());
  if (missing.length) fail(1, "missing configuration: " + missing.join(", "));
  let url: string;
  try {
    url = directDatabaseUrl(process.env);
  } catch (e) {
    fail(1, (e as Error).message + ". Nothing was done.");
  }

  let confirm = "";
  if (apply) {
    if (!process.stdin.isTTY) fail(1, "--apply needs an interactive terminal; nothing was done");
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    confirm = await rl.question("This writes the Coders' Cafe data into one workspace. Type that organization's exact name: ");
    rl.close();
  }

  const db = new PrismaClient({ datasources: { db: { url } }, log: ["error"] });
  try {
    // The preview also needs the name: read it from the database for the preview only.
    if (!apply) {
      // tenant-scope: an operator command naming one organization by id
      const org = await db.organization.findUnique({ where: { id: process.env.IMPORT_ORGANIZATION_ID!.trim() }, select: { name: true } });
      confirm = org?.name ?? "";
    }
    const r = await operatorImportCodersCafe(db, {
      organizationId: process.env.IMPORT_ORGANIZATION_ID!,
      outletId: process.env.IMPORT_OUTLET_ID!,
      ownerEmail: process.env.IMPORT_OWNER_EMAIL!,
      confirmOrganizationName: confirm,
      apply,
    });
    print(r);
    if (!r.canImport) fail(2, "the import would conflict with this workspace's own data (its menu is not empty, or a record clashes); nothing was written");
  } catch (e) {
    const err = e as { name?: string; message?: string };
    if (err.name === "ConflictError") fail(2, "the import conflicts with this workspace's own data (its menu is not empty, or a record clashes); nothing was written. Run the preview for the counts.");
    if (err.name?.startsWith("PrismaClient")) fail(3, "database error: " + (err.message?.split("\n").filter(Boolean).slice(-1)[0] ?? "unknown"));
    fail(2, (err.message ?? String(e)).split("\n")[0]);
  } finally {
    await db.$disconnect();
  }
}

void main();
