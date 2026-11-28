// Set EXPECTED_MIGRATION (src/server/ops/readiness.ts) to the newest migration, in one step.
//
//   npm run migration:pin            # update the file
//   npm run migration:pin -- --check # only verify (exit 1 if it is out of date); for CI
//
// Both histories (prisma/migrations for SQLite and prisma/postgres/migrations for PostgreSQL) must have the same
// newest migration; if they disagree the script stops and says which one is missing it.
import { readdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const newest = (dir) => {
  const names = readdirSync(join(root, dir), { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(join(root, dir, e.name, "migration.sql")))
    .map((e) => e.name)
    .sort();
  return names.at(-1);
};

const sqlite = newest("prisma/migrations");
const pg = newest("prisma/postgres/migrations");
if (sqlite !== pg) {
  console.error(`The two histories disagree: SQLite newest is ${sqlite}, PostgreSQL newest is ${pg}. Add the missing migration to the other history first.`);
  process.exit(1);
}
const file = join(root, "src/server/ops/readiness.ts");
const src = readFileSync(file, "utf8");
const m = src.match(/export const EXPECTED_MIGRATION = "([^"]+)";/);
if (!m) {
  console.error("EXPECTED_MIGRATION not found in src/server/ops/readiness.ts");
  process.exit(1);
}
if (m[1] === sqlite) {
  console.log(`EXPECTED_MIGRATION is up to date (${sqlite}).`);
  process.exit(0);
}
if (process.argv.includes("--check")) {
  console.error(`EXPECTED_MIGRATION is ${m[1]} but the newest migration is ${sqlite}. Run: npm run migration:pin`);
  process.exit(1);
}
writeFileSync(file, src.replace(m[0], `export const EXPECTED_MIGRATION = "${sqlite}";`));
console.log(`EXPECTED_MIGRATION updated: ${m[1]} -> ${sqlite}`);
