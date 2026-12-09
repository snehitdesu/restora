/**
 * Operator command: import a restaurant's customer list (name, phone) into its workspace. Rules and checks:
 * src/server/services/customerImport.ts. Nobody gets marketing consent by being imported.
 *
 *   IMPORT_ORGANIZATION_ID  the organization's id
 *   IMPORT_CUSTOMERS_CSV    path to a CSV with a "Name" and a "Phone Number" column (save the spreadsheet as CSV)
 *   DATABASE_URL            the database (written to a local file by the host's tooling; never printed)
 *   OPERATOR_REASON         why (recorded in the restaurant's audit history and told to its owner: server/ops/operatorAccess.ts)
 *
 *   npx tsx scripts/import-customers.ts            preview: writes nothing, prints counts and line numbers
 *   npx tsx scripts/import-customers.ts --apply    the import, after typing the organization's exact name
 *
 * Prints counts and line numbers only: never a name, a number or the URL.
 */
import { PrismaClient } from "@prisma/client";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { directDatabaseUrl } from "./hosted-migrate.mjs";
import { importCustomersOperator } from "@/server/services/customerImport";
import { operatorReason, recordOperatorAccess } from "@/server/ops/operatorAccess";

function fail(code: number, message: string): never {
  process.stderr.write("import-customers: " + message + "\n");
  process.exit(code);
}

async function main(): Promise<void> {
  const apply = process.argv.includes("--apply");
  const id = process.env.IMPORT_ORGANIZATION_ID?.trim();
  const file = process.env.IMPORT_CUSTOMERS_CSV?.trim();
  if (!id || !file) fail(1, "set IMPORT_ORGANIZATION_ID and IMPORT_CUSTOMERS_CSV. Nothing was done.");
  const why = operatorReason();
  if ("error" in why) fail(1, why.error + ". Nothing was done.");
  let csv: string;
  try {
    csv = readFileSync(file, "utf8");
  } catch {
    fail(1, "the CSV file cannot be read. Nothing was done.");
  }
  let url: string;
  try {
    url = directDatabaseUrl(process.env);
  } catch (e) {
    fail(1, (e as Error).message + ". Nothing was done.");
  }
  const db = new PrismaClient({ datasources: { db: { url } } });
  try {
    const org = await db.organization.findUnique({ where: { id }, select: { name: true } });
    if (!org) fail(2, "no organization has that id. Nothing was done.");
    let confirm = "";
    if (apply) {
      if (!process.stdin.isTTY) fail(1, "--apply needs an interactive terminal; nothing was done");
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      confirm = await rl.question("This adds the customers to one workspace. Type that organization's exact name: ");
      rl.close();
    }
    await recordOperatorAccess(db, id, { tool: "import-customers", reason: why.reason, writes: apply });
    const r = await importCustomersOperator(db, { organizationId: id, confirmOrganizationName: apply ? confirm : org.name, csv, apply });
    process.stdout.write(
      `Organization: ${r.organizationName}\n` +
      `${r.applied ? "Imported" : "Preview (nothing written)"}: ${r.rows} rows read; ${r.toCreate} new customers; ` +
      `${r.skippedExisting} already in the workspace; ${r.skippedRepeated} repeated in the file; ${r.problems.length} to fix\n` +
      (r.problems.length ? `Lines to fix: ${r.problems.slice(0, 50).map((p) => `${p.line} (${p.reason})`).join(", ")}\n` : ""),
    );
    if (r.applied) process.stdout.write(`Created ${r.created}. No consent was recorded for any of them.\n`);
  } catch (e) {
    fail(3, (e as Error).message);
  } finally {
    await db.$disconnect();
  }
}

main();
