// One step for a database change (must-do): after editing prisma/schema.prisma, write BOTH migration histories and
// pin the newest migration, instead of three hand-made steps.
//
//   npm run migration:new -- <snake_case_name> "<one-line reason>"
//
// 1. Compares the edited schema with the committed one (git HEAD), for SQLite (desktop) and PostgreSQL (hosted).
// 2. Writes prisma/migrations/<stamp>_<name>/migration.sql and prisma/postgres/migrations/<stamp>_<name>/migration.sql
//    with the reason as a header. SQLite table rebuilds are flagged: prefer an ALTER TABLE ADD COLUMN when the change
//    only adds a column (a rebuild copies the table on every installed desktop).
// 3. Regenerates prisma/postgres/schema.prisma and pins EXPECTED_MIGRATION (scripts/ops/pin-migration.mjs).
// Does not connect to a database.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { toPostgresSchema } from "../pg-schema.mjs";

const require = createRequire(import.meta.url);

/** "20261130143000" in UTC. */
export const stamp = (d = new Date()) => d.toISOString().replace(/[-:T]/g, "").slice(0, 14);
export const validName = (n) => /^[a-z][a-z0-9_]{2,60}$/.test(n ?? "");

function diff(from, to) {
  const cli = require.resolve("prisma/build/index.js");
  return execFileSync(process.execPath, [cli, "migrate", "diff", "--from-schema-datamodel", from, "--to-schema-datamodel", to, "--script"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
}

export function main(argv = process.argv.slice(2), cwd = process.cwd()) {
  const [name, reason] = argv;
  if (!validName(name) || !reason) {
    console.error('Usage: npm run migration:new -- <snake_case_name> "<one-line reason>"');
    return 2;
  }
  const tmp = mkdtempSync(path.join(tmpdir(), "restora-migration-"));
  const oldSqlite = path.join(tmp, "old.prisma");
  const oldPg = path.join(tmp, "old-pg.prisma");
  const newPg = path.join(tmp, "new-pg.prisma");
  const committed = execFileSync("git", ["show", "HEAD:prisma/schema.prisma"], { cwd, encoding: "utf8" });
  const current = readFileSync(path.join(cwd, "prisma/schema.prisma"), "utf8");
  const same = (x) => x.replace(/\r\n/g, "\n").trim();
  if (same(committed) === same(current)) {
    console.error("prisma/schema.prisma has no change against HEAD: nothing to migrate.");
    return 2;
  }
  writeFileSync(oldSqlite, committed);
  writeFileSync(oldPg, toPostgresSchema(committed, { previous: true }));
  writeFileSync(newPg, toPostgresSchema(current));
  writeFileSync(path.join(cwd, "prisma/postgres/schema.prisma"), toPostgresSchema(current));

  const dir = `${stamp()}_${name}`;
  const header = `-- ${reason}\n\n`;
  const sqlite = diff(oldSqlite, path.join(cwd, "prisma/schema.prisma"));
  const pg = diff(oldPg, newPg);
  if (!/\b(CREATE|ALTER|DROP)\b/.test(sqlite + pg)) {
    console.error("The schema change needs no SQL (comments or formatting only): nothing written.");
    return 2;
  }
  for (const [base, sql] of [["prisma/migrations", sqlite], ["prisma/postgres/migrations", pg]]) {
    mkdirSync(path.join(cwd, base, dir), { recursive: true });
    writeFileSync(path.join(cwd, base, dir, "migration.sql"), header + sql);
  }
  console.log(`wrote prisma/migrations/${dir} and prisma/postgres/migrations/${dir}`);
  if (/RedefineTables|CREATE TABLE "new_/.test(sqlite)) {
    console.warn("note: the SQLite migration rebuilds a table. If the change only adds a column, replace it with ALTER TABLE ... ADD COLUMN.");
  }
  execFileSync(process.execPath, [path.join(cwd, "scripts/ops/pin-migration.mjs")], { cwd, stdio: "inherit" });
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main();
