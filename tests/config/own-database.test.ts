/**
 * tests/support/ownDatabase.ts: a file that runs the unscoped worker tick gets a fresh, migrated
 * database of its own, and what it writes never reaches the run's shared database (nor the reverse).
 */
import { describe, it, expect, afterAll, vi } from "vitest";
const before = await vi.hoisted(async () => {
  const runUrl = process.env.DATABASE_URL ?? "";
  const runFile = process.env.VITEST_SQLITE_DB ?? "";
  const own = (await import("../support/ownDatabase")).useOwnSqliteDatabase();
  return { runUrl, runFile, own };
});
import fs from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { prisma } from "@/server/db/client";
import { sqliteTestDbPath } from "../../vitest.global-setup";
import { useOwnSqliteDatabase } from "../support/ownDatabase";

const pg = !before.runUrl.startsWith("file:");
const shared = pg ? null : new PrismaClient({ datasources: { db: { url: before.runUrl } } });
afterAll(async () => { await shared?.$disconnect(); await prisma.$disconnect(); });

describe.skipIf(pg)("a file with its own database", () => {
  it("is a fresh file named for this test worker, never the run's database", () => {
    expect(before.own).toBe(sqliteTestDbPath(process.pid));
    expect(path.resolve(before.own!)).not.toBe(path.resolve(before.runFile));
    expect(process.env.DATABASE_URL).toBe(`file:${before.own!.replace(/\\/g, "/")}`);
    expect(fs.existsSync(before.own!)).toBe(true);
  });

  it("is migrated and starts empty", async () => {
    expect(await prisma.organization.count()).toBe(0);
    expect(await prisma.outlet.count()).toBe(0);
  });

  it("writes stay in it: the run's shared database never sees them, and the reverse", async () => {
    const mine = await prisma.organization.create({ data: { name: `Own db ${Date.now()}` } });
    const theirs = await shared!.organization.create({ data: { name: `Shared db ${Date.now()}` } });
    expect(await shared!.organization.findUnique({ where: { id: mine.id } })).toBeNull();
    expect(await prisma.organization.findUnique({ where: { id: theirs.id } })).toBeNull();
    await shared!.organization.delete({ where: { id: theirs.id } });
  });

  it("refuses to switch once the Prisma client exists (it must be called from vi.hoisted)", () => {
    expect(() => useOwnSqliteDatabase()).toThrow(/before the Prisma client is created/);
  });
});
