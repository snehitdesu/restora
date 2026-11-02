/**
 * RESTORA Desktop first run and onboarding (desktop/runtime/firstRun.ts):
 *  - with the Coders' Cafe data (services/codersCafeData.ts), the import is followed by completeSetup as the new
 *    Owner: setupCompleted is true and the single audit row is the Owner's (so the setup guard lets them through);
 *  - without the starter menu the restaurant is new: setupCompleted stays false and the Owner gets onboarding;
 *  - when the import fails, nothing is completed: onboarding stays.
 * Each case uses its own fresh SQLite file (first run refuses a non-empty database).
 */
import { describe, it, expect, afterAll, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { settleAfterCommit } from "@/server/services/afterCommit";

// Failure injection for the import only; the real implementation runs unless a test sets `failImport`.
const flags = vi.hoisted(() => ({ failImport: false }));
vi.mock("@/server/services/codersCafeData", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/server/services/codersCafeData")>();
  return {
    ...real,
    importCodersCafeData: (...args: Parameters<typeof real.importCodersCafeData>) =>
      flags.failImport ? Promise.reject(new Error("starter import failed (injected)")) : real.importCodersCafeData(...args),
  };
});

const { runFirstRun } = await import("../../desktop/runtime/firstRun");

const require = createRequire(import.meta.url);
const prismaCli = require.resolve("prisma/build/index.js");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aharos-first-run-starter-"));
const pg = process.env.TEST_DATABASE_URL?.startsWith("postgres");
const clients: PrismaClient[] = [];

const input = { organizationName: "Coders' Cafe", outletName: "Coders' Cafe", outletCode: "CC01", ownerName: "Cafe Owner", ownerEmail: "owner@coderscafe.example", ownerPassword: "Tandoor#Kitchen2026" };

function freshDb(name: string): PrismaClient {
  const url = `file:${path.join(dir, `${name}.db`).replace(/\\/g, "/")}`;
  execFileSync(process.execPath, [prismaCli, "db", "push", "--skip-generate", "--accept-data-loss"], { stdio: "ignore", env: { ...process.env, DATABASE_URL: url } });
  const db = new PrismaClient({ datasources: { db: { url } } });
  clients.push(db);
  return db;
}

describe.skipIf(pg)("first run and onboarding on RESTORA Desktop", () => {
  afterAll(async () => {
    await settleAfterCommit();
    for (const c of clients) await c.$disconnect();
  });

  it("with the starter menu: imports it, completes setup as the Owner (audited), and the Owner is not sent to /setup", async () => {
    const db = freshDb("with-starter");
    const r = await runFirstRun(db, input, { starterMenu: true });
    if (!r.starter || "error" in r.starter) throw new Error(`starter failed: ${JSON.stringify(r.starter)}`);
    // The owner's Coders' Cafe data (services/codersCafeData.ts; counts verified in tests/domain/coders-cafe-data.test.ts).
    expect(r.starter.items).toBe(149);
    expect(r.starter.tablesCreated).toHaveLength(10);
    expect(r.setupCompleted).toBe(true);
    expect(await db.menuItem.count({ where: { organizationId: r.organizationId } })).toBe(149);
    expect(await db.vendor.count({ where: { organizationId: r.organizationId } })).toBe(3);
    expect(await db.inventoryLedger.count({ where: { organizationId: r.organizationId, txnType: "OPENING_BALANCE" } })).toBe(11);
    expect((await db.organization.findUniqueOrThrow({ where: { id: r.organizationId } })).setupCompleted).toBe(true);

    // Completed through services/setup.ts: exactly one audit row, attributed to the Owner.
    const owner = await db.user.findUniqueOrThrow({ where: { email: input.ownerEmail } });
    const audits = await db.auditLog.findMany({ where: { organizationId: r.organizationId, entityType: "OrganizationSetup" } });
    expect(audits).toHaveLength(1);
    expect(audits[0].actorId).toBe(owner.id);
    expect(audits[0].after).toContain("\"setupCompleted\":true");
    expect(audits[0].action).toBe("UPDATE");
    // The guard (lib/auth/setupCheck.ts, tested in tests/db/seeded-orgs-setup-complete.test.ts) lets a set-up owner through.
  });

  it("without the starter menu: the restaurant is new, setup is not completed and the Owner gets onboarding", async () => {
    const db = freshDb("without-starter");
    const r = await runFirstRun(db, input);
    expect(r.starter).toBeNull();
    expect(r.setupCompleted).toBe(false);
    expect(await db.menuItem.count({ where: { organizationId: r.organizationId } })).toBe(0);
    expect((await db.organization.findUniqueOrThrow({ where: { id: r.organizationId } })).setupCompleted).toBe(false);
    expect(await db.auditLog.count({ where: { organizationId: r.organizationId, entityType: "OrganizationSetup" } })).toBe(0);
  });

  it("when the starter import fails: the error is reported, nothing is imported and setup is not completed", async () => {
    const db = freshDb("starter-fails");
    flags.failImport = true;
    try {
      const r = await runFirstRun(db, input, { starterMenu: true });
      expect(r.starter).toEqual({ error: "starter import failed (injected)" });
      expect(r.setupCompleted).toBe(false);
      expect(await db.menuItem.count({ where: { organizationId: r.organizationId } })).toBe(0);
      expect((await db.organization.findUniqueOrThrow({ where: { id: r.organizationId } })).setupCompleted).toBe(false);
      expect(await db.auditLog.count({ where: { organizationId: r.organizationId, entityType: "OrganizationSetup" } })).toBe(0);
      // The restaurant itself still exists (a failed import never undoes setup) and the Owner got recovery codes.
      expect("codes" in r.recovery).toBe(true);
    } finally {
      flags.failImport = false;
    }
  });
});
