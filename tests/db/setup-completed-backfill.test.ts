/**
 * Organization.setupCompleted backfill (prisma/migrations/20261103100000_setup_completed_existing_orgs).
 *
 * The REAL migration files are applied to a throwaway SQLite file by the REAL desktop migrator (the same code an
 * installed café PC runs on upgrade; `prisma migrate deploy` applies the same SQL on a server):
 *  - a database is first brought to the schema just BEFORE the backfill and given organizations in each state;
 *  - the backfill then marks complete exactly the organizations that already have a menu (they were operating
 *    before onboarding existed) and leaves menu-less organizations in onboarding;
 *  - organizations created AFTER the migration keep the column default (false), even once they have a menu,
 *    and re-running the migrator never re-applies the backfill.
 * The PostgreSQL twin is checked for the same predicate (text only: no PostgreSQL server in this suite).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { applyMigrations, loadMigrations } from "../../desktop/runtime/migrator";
import { sqliteUrl } from "../../desktop/runtime/backup";

const BACKFILL = "20261103100000_setup_completed_existing_orgs";
const MIGRATIONS = loadMigrations(path.join(process.cwd(), "prisma", "migrations"));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "restora-setup-backfill-"));
let db: PrismaClient;

/** Raw insert, for the same reason as org(): menu columns added by later migrations (allergens, spice) are not in this old schema. */
const dish = (organizationId: string, name: string) =>
  db.$executeRawUnsafe(`INSERT INTO "MenuItem" ("id", "organizationId", "name", "updatedAt") VALUES (?, ?, ?, CURRENT_TIMESTAMP)`, `mi_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`, organizationId, name);

const org = async (name: string, opts: { menuItems?: number; setupCompleted?: boolean } = {}) => {
  // Raw insert: this database is at an old schema, and the Prisma client sends every column of the current one
  // (e.g. isDemo, which a later migration adds), so a client create would fail here.
  const id = `org_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
  await db.$executeRawUnsafe(`INSERT INTO "Organization" ("id", "name", "setupCompleted", "updatedAt") VALUES (?, ?, ?, CURRENT_TIMESTAMP)`, id, name, opts.setupCompleted ? 1 : 0);
  for (let i = 0; i < (opts.menuItems ?? 0); i++) await dish(id, `${name} dish ${i}`);
  return id;
};
const done = async (id: string) => (await db.organization.findUniqueOrThrow({ where: { id }, select: { setupCompleted: true } })).setupCompleted;

/** The desktop migrator and this file database are SQLite-only (as in tests/desktop/*); PostgreSQL: setup-completed-backfill-pg.test.ts. */
const pg = process.env.TEST_DATABASE_URL?.startsWith("postgres");

describe.skipIf(pg)("setupCompleted backfill for organizations that existed before onboarding (SQLite, desktop migrator)", () => {
  beforeAll(async () => {
    db = new PrismaClient({ datasources: { db: { url: `${sqliteUrl(path.join(tmp, "upgrade.db"))}?connection_limit=1` } }, log: ["error"] });
  });
  afterAll(async () => {
    await db.$disconnect();
  });
  let operating: string, operatingOther: string, fresh: string, alreadyDone: string;

  it("the backfill exists and comes after the column it fills", () => {
    const names = MIGRATIONS.map((m) => m.name);
    expect(names).toContain(BACKFILL);
    expect(names.indexOf("20261101092558_add_organization_setup_completed")).toBeGreaterThanOrEqual(0);
    expect(names.indexOf("20261101092558_add_organization_setup_completed")).toBeLessThan(names.indexOf(BACKFILL));
  });

  it("marks complete only organizations that already have a menu", async () => {
    // The database as it was before this release's backfill (column present, every row false).
    const before = await applyMigrations(db, MIGRATIONS.filter((m) => m.name < BACKFILL));
    expect(before.applied).not.toContain(BACKFILL);
    operating = await org("Operating cafe", { menuItems: 3 });
    operatingOther = await org("Second operating cafe", { menuItems: 1 });
    fresh = await org("Freshly bootstrapped, not onboarded");
    alreadyDone = await org("Completed before the backfill", { setupCompleted: true });
    expect([await done(operating), await done(operatingOther), await done(fresh), await done(alreadyDone)]).toEqual([false, false, false, true]);

    const upgrade = await applyMigrations(db, MIGRATIONS);
    // The backfill first, then any later migration of this release (e.g. 20261104100000_invoice_unclassified_tax).
    expect(upgrade.applied).toEqual(MIGRATIONS.map((m) => m.name).filter((n) => n >= BACKFILL));
    expect(upgrade.applied[0]).toBe(BACKFILL);
    expect(await done(operating)).toBe(true);
    expect(await done(operatingOther)).toBe(true);
    expect(await done(fresh)).toBe(false); // gets onboarding
    expect(await done(alreadyDone)).toBe(true); // never set back to false
  });

  it("never touches organizations created after the migration, and is not re-applied", async () => {
    const newcomer = await org("Created after the upgrade");
    expect(await done(newcomer)).toBe(false);
    await dish(newcomer, "Imported during onboarding");
    const again = await applyMigrations(db, MIGRATIONS);
    expect(again.applied).toEqual([]);
    expect(await done(newcomer)).toBe(false); // stays in onboarding until the owner completes it
    expect(await done(fresh)).toBe(false);
  });

});

afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("setupCompleted backfill migration files (text; every database)", () => {
  it("the backfill changes nothing but setupCompleted", async () => {
    const sql = MIGRATIONS.find((m) => m.name === BACKFILL)!.sql.replace(/--.*$/gm, "").trim();
    expect(sql).toMatch(/^UPDATE "Organization" SET "setupCompleted" = 1\s+WHERE "setupCompleted" = 0\s+AND EXISTS \(SELECT 1 FROM "MenuItem" WHERE "MenuItem"\."organizationId" = "Organization"\."id"\);$/);
  });

  it("the PostgreSQL twin has the same name and predicate (text check; not executed here)", () => {
    const pg = fs.readFileSync(path.join(process.cwd(), "prisma", "postgres", "migrations", BACKFILL, "migration.sql"), "utf8").replace(/--.*$/gm, "").trim();
    expect(pg).toMatch(/^UPDATE "Organization" SET "setupCompleted" = true\s+WHERE "setupCompleted" = false\s+AND EXISTS \(SELECT 1 FROM "MenuItem" WHERE "MenuItem"\."organizationId" = "Organization"\."id"\);$/);
  });
});
