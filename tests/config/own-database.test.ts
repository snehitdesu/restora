/**
 * tests/support/ownDatabase.ts: a file that runs the unscoped worker tick gets a fresh, migrated
 * database of its own, and what it writes never reaches the run's shared database (nor the reverse).
 * SQLite: a per-worker file. PostgreSQL (npm run test:pg): a separate database on the same server.
 */
import { describe, it, expect, afterAll, vi } from "vitest";
const before = await vi.hoisted(async () => {
  const runUrl = process.env.DATABASE_URL ?? "";
  const runFile = process.env.VITEST_SQLITE_DB ?? "";
  const own = (await import("../support/ownDatabase")).useOwnDatabase();
  return { runUrl, runFile, own };
});
import fs from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { prisma } from "@/server/db/client";
import { sqliteTestDbPath } from "../../vitest.global-setup";
import { useOwnDatabase, useOwnSqliteDatabase } from "../support/ownDatabase";

const pg = /^postgres(ql)?:/.test(before.runUrl);
const shared = new PrismaClient({ datasources: { db: { url: before.runUrl } } });
afterAll(async () => { await shared.$disconnect(); await prisma.$disconnect(); });

describe("a file with its own database", () => {
  it("is a fresh database of its own, never the run's database", () => {
    expect(before.own).toBeTruthy();
    if (pg) {
      const own = new URL(before.own!), run = new URL(before.runUrl);
      expect(own.pathname).not.toBe(run.pathname);
      expect(own.pathname.startsWith(`${run.pathname}_own_${process.pid}_`)).toBe(true);
      expect([own.host, own.username]).toEqual([run.host, run.username]); // same disposable server
      expect(process.env.DATABASE_URL).toBe(before.own);
    } else {
      expect(before.own).toBe(sqliteTestDbPath(process.pid));
      expect(path.resolve(before.own!)).not.toBe(path.resolve(before.runFile));
      expect(process.env.DATABASE_URL).toBe(`file:${before.own!.replace(/\\/g, "/")}`);
      expect(fs.existsSync(before.own!)).toBe(true);
    }
  });

  it("is migrated and starts empty", async () => {
    expect(await prisma.organization.count()).toBe(0);
    expect(await prisma.outlet.count()).toBe(0);
  });

  it("writes stay in it: the run's shared database never sees them, and the reverse", async () => {
    const mine = await prisma.organization.create({ data: { name: `Own db ${Date.now()}` } });
    const theirs = await shared.organization.create({ data: { name: `Shared db ${Date.now()}` } });
    expect(await shared.organization.findUnique({ where: { id: mine.id } })).toBeNull();
    expect(await prisma.organization.findUnique({ where: { id: theirs.id } })).toBeNull();
    await shared.organization.delete({ where: { id: theirs.id } });
  });

  it("refuses to switch once the Prisma client exists (it must be called from vi.hoisted)", () => {
    expect(() => useOwnDatabase()).toThrow(/before the Prisma client is created/);
    expect(useOwnSqliteDatabase).toBe(useOwnDatabase);
  });
});
