/**
 * PostgreSQL: the setupCompleted backfill through `prisma migrate deploy` — the production path.
 * Runs only under `npm run test:pg` (TEST_DATABASE_URL=postgresql://…); the SQLite twin is
 * tests/db/setup-completed-backfill.test.ts (desktop migrator).
 *
 * In a throwaway database of its own (created and dropped here, never the suite's database):
 *  1. deploy the committed PostgreSQL history WITHOUT the backfill (a server on the previous release);
 *  2. add organizations: two with a menu, one without, one already complete;
 *  3. deploy the full committed history: exactly the backfill is applied;
 *  4. organizations with a menu are complete, the others are not; a later organization stays false and a
 *     second deploy applies nothing; the deployed schema has no drift from the generated datamodel.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { prisma } from "@/server/db/client";

const pg = /^postgres(ql)?:/.test(process.env.DATABASE_URL ?? "");
const BACKFILL = "20261103100000_setup_completed_existing_orgs";
const RUN = Date.now().toString(36);
const dbName = `restora_backfill_${RUN}`;
const require = createRequire(import.meta.url);
const prismaCli = require.resolve("prisma/build/index.js");
const realSchema = path.join(process.cwd(), "prisma", "postgres", "schema.prisma");
const realMigrations = path.join(process.cwd(), "prisma", "postgres", "migrations");
let url = "";
let tmp = "";
let db: PrismaClient | undefined;

/** Run the Prisma CLI against the throwaway database; returns stdout+stderr and the exit code. */
function cli(args: string[]): { code: number; out: string } {
  try {
    const out = execFileSync(process.execPath, [prismaCli, ...args], { env: { ...process.env, DATABASE_URL: url }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return { code: 0, out };
  } catch (e) {
    const err = e as { status?: number; stdout?: string; stderr?: string };
    return { code: err.status ?? 1, out: `${err.stdout ?? ""}${err.stderr ?? ""}` };
  }
}
const done = async (id: string) => (await db!.organization.findUniqueOrThrow({ where: { id }, select: { setupCompleted: true } })).setupCompleted;
const org = async (name: string, opts: { menuItems?: number; setupCompleted?: boolean } = {}) => {
  const o = await db!.organization.create({ data: { name, ...(opts.setupCompleted !== undefined ? { setupCompleted: opts.setupCompleted } : {}) } });
  for (let i = 0; i < (opts.menuItems ?? 0); i++) await db!.menuItem.create({ data: { organizationId: o.id, name: `${name} dish ${i}` } });
  return o.id;
};

describe.runIf(pg)("setupCompleted backfill on PostgreSQL (prisma migrate deploy)", () => {
  beforeAll(async () => {
    await prisma.$executeRawUnsafe(`CREATE DATABASE "${dbName}"`);
    const u = new URL(process.env.DATABASE_URL!);
    u.pathname = `/${dbName}`;
    url = u.toString();
    // The previous release: the committed history minus the backfill, next to a copy of the generated schema.
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "restora-pg-backfill-"));
    fs.copyFileSync(realSchema, path.join(tmp, "schema.prisma"));
    fs.mkdirSync(path.join(tmp, "migrations"));
    for (const entry of fs.readdirSync(realMigrations, { withFileTypes: true })) {
      if (entry.name === BACKFILL) continue;
      fs.cpSync(path.join(realMigrations, entry.name), path.join(tmp, "migrations", entry.name), { recursive: true });
    }
  }, 60_000);

  afterAll(async () => {
    await db?.$disconnect();
    await prisma.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  }, 60_000);

  let operating: string, operatingOther: string, fresh: string, alreadyDone: string;

  it("deploys the previous history, then exactly the backfill, marking only organizations with a menu", async () => {
    const before = cli(["migrate", "deploy", "--schema", path.join(tmp, "schema.prisma")]);
    expect(before.code, before.out).toBe(0);
    db = new PrismaClient({ datasources: { db: { url } }, log: ["error"] });
    const applied = await db.$queryRawUnsafe<{ migration_name: string }[]>(`SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NOT NULL`);
    expect(applied.map((r) => r.migration_name)).not.toContain(BACKFILL);
    expect(applied.map((r) => r.migration_name)).toContain("20261101092558_add_organization_setup_completed");

    operating = await org("Operating cafe", { menuItems: 3 });
    operatingOther = await org("Second operating cafe", { menuItems: 1 });
    fresh = await org("Freshly bootstrapped, not onboarded");
    alreadyDone = await org("Completed before the backfill", { setupCompleted: true });

    const upgrade = cli(["migrate", "deploy", "--schema", realSchema]);
    expect(upgrade.code, upgrade.out).toBe(0);
    expect(upgrade.out).toContain(BACKFILL);
    const after = await db.$queryRawUnsafe<{ migration_name: string }[]>(`SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NOT NULL ORDER BY finished_at DESC LIMIT 1`);
    expect(after[0].migration_name).toBe(BACKFILL);

    expect(await done(operating)).toBe(true);
    expect(await done(operatingOther)).toBe(true);
    expect(await done(fresh)).toBe(false);
    expect(await done(alreadyDone)).toBe(true);
  }, 240_000);

  it("leaves later organizations alone, re-deploys nothing, and has no schema drift", async () => {
    const newcomer = await org("Created after the upgrade");
    await db!.menuItem.create({ data: { organizationId: newcomer, name: "Imported during onboarding" } });
    expect(await done(newcomer)).toBe(false);

    const again = cli(["migrate", "deploy", "--schema", realSchema]);
    expect(again.code, again.out).toBe(0);
    expect(again.out).toMatch(/No pending migrations to apply/);
    expect(await done(newcomer)).toBe(false);
    expect(await done(fresh)).toBe(false);

    const status = cli(["migrate", "status", "--schema", realSchema]);
    expect(status.code, status.out).toBe(0);
    expect(status.out).toMatch(/Database schema is up to date/);
    const drift = cli(["migrate", "diff", "--from-url", url, "--to-schema-datamodel", realSchema, "--exit-code"]);
    expect(drift.code, drift.out).toBe(0);
  }, 240_000);
});
