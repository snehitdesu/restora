/**
 * AUTH-06 downgrade guard (docs/security/AUTH06_ROLLBACK_COMPATIBILITY.md), on real SQLite files with the real
 * migration set and the real desktop migrator.
 *
 * A build from before AUTH-06 verifies bcrypt only. If it opened a database the current build had used, every account
 * whose hash was upgraded to scrypt (or set on the current build) would be locked out. The marker migration makes the
 * older build's own migrator — unchanged since 2026-10-04, so identical in every shipped release candidate — refuse
 * that database at start-up, before anything is read or written.
 */
import { afterAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { applyMigrations, inspectMigrations, loadMigrations, MigrationRefusedError } from "../../desktop/runtime/migrator";
import { splitSqlStatements } from "../../desktop/runtime/sqlSplit";
import { sqliteUrl } from "../../desktop/runtime/backup";
import { EXPECTED_MIGRATION } from "@/server/ops/readiness";

const MARKER = "20261116100000_auth06_password_scheme_marker";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aharos-auth06-"));
const clients: PrismaClient[] = [];
const open = (file: string) => {
  const c = new PrismaClient({ datasources: { db: { url: `${sqliteUrl(file)}?connection_limit=1` } }, log: ["error"] });
  clients.push(c);
  return c;
};
afterAll(async () => {
  await Promise.all(clients.map((c) => c.$disconnect().catch(() => undefined)));
  fs.rmSync(tmp, { recursive: true, force: true });
});

const MIGRATIONS = loadMigrations(path.join(process.cwd(), "prisma", "migrations"));
/** What a pre-AUTH-06 build ships: every migration before the marker. */
const PRE_AUTH06 = MIGRATIONS.filter((m) => m.name < MARKER);
/** The marker and every migration released after it (e.g. 20261119100000_print_owner_defaults). */
const FROM_MARKER = MIGRATIONS.filter((m) => m.name >= MARKER).map((m) => m.name);

describe("AUTH-06 marker migration", () => {
  it("is in this build (its expected migration or an earlier one), byte-identical in both histories, with no SQL to run", () => {
    expect(MIGRATIONS.map((m) => m.name)).toContain(MARKER);
    expect(EXPECTED_MIGRATION >= MARKER).toBe(true);
    const sqlite = fs.readFileSync(path.join("prisma", "migrations", MARKER, "migration.sql"), "utf8").replace(/\r\n/g, "\n");
    const pg = fs.readFileSync(path.join("prisma", "postgres", "migrations", MARKER, "migration.sql"), "utf8").replace(/\r\n/g, "\n");
    expect(pg).toBe(sqlite);
    expect(splitSqlStatements(sqlite)).toEqual([]); // comments only: nothing to execute, nothing to change
  });

  it("an upgrade from a pre-AUTH-06 database applies it and leaves the database consistent", async () => {
    const db = open(path.join(tmp, "upgrade.db"));
    await applyMigrations(db, PRE_AUTH06);
    const r = await applyMigrations(db, MIGRATIONS);
    expect(r.applied).toEqual(FROM_MARKER);
    expect(r.status).toMatchObject({ pending: [], problems: [] });
  });
});

describe("downgrade: a pre-AUTH-06 build opening an upgraded database", () => {
  it("is refused by the older build's migrator before anything is touched", async () => {
    const db = open(path.join(tmp, "downgrade.db"));
    await applyMigrations(db, MIGRATIONS); // the database after running this release
    const before = await db.$queryRawUnsafe<{ n: bigint }[]>('SELECT COUNT(*) AS n FROM "_prisma_migrations"');

    const status = await inspectMigrations(db, PRE_AUTH06);
    expect([...status.problems].sort()).toEqual(FROM_MARKER.map((n) => `Migration ${n} is not known to this Aharos version (the database was written by a newer version)`).sort());
    await expect(applyMigrations(db, PRE_AUTH06)).rejects.toBeInstanceOf(MigrationRefusedError);

    const after = await db.$queryRawUnsafe<{ n: bigint }[]>('SELECT COUNT(*) AS n FROM "_prisma_migrations"');
    expect(Number(after[0].n)).toBe(Number(before[0].n));
  });

  it("the same database still opens normally with this build (roll-forward is the supported path)", async () => {
    const db = open(path.join(tmp, "downgrade.db"));
    expect(await inspectMigrations(db, MIGRATIONS)).toMatchObject({ state: "managed", pending: [], problems: [] });
  });
});
