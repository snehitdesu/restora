/**
 * RESTORA Desktop first run (desktop/runtime/firstRun.ts, dbtool `bootstrap`): the Owner leaves setup holding their
 * recovery codes, because an offline counter computer has no email and no safe local "reset the owner" button.
 * Against a throwaway SQLite database (bootstrap only runs on an empty one).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { runFirstRun } from "../../desktop/runtime/firstRun";
import { redeemRecoveryCode, recoverySetupGaps, hashRecoveryCode, normalizeRecoveryCode, RECOVERY_CODE_COUNT } from "@/server/auth/recoveryCodes";
import { loginWithPassword } from "@/server/auth/login";
import { settleAfterCommit } from "@/server/services/afterCommit";

const require = createRequire(import.meta.url);
const prismaCli = require.resolve("prisma/build/index.js");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aharos-first-run-"));
const pg = process.env.TEST_DATABASE_URL?.startsWith("postgres");
let db: PrismaClient;

const PASSWORD = "Owner#Strong2026";
const input = { organizationName: "Spice Route Hospitality", outletName: "Indiranagar", outletCode: "BLR01", ownerName: "Anita Rao", ownerEmail: "anita@spiceroute.example", ownerPassword: PASSWORD };

describe.skipIf(pg)("first run on RESTORA Desktop", () => {
  beforeAll(async () => {
    const url = `file:${path.join(dir, "first-run.db").replace(/\\/g, "/")}`;
    execFileSync(process.execPath, [prismaCli, "db", "push", "--skip-generate", "--accept-data-loss"], { stdio: "ignore", env: { ...process.env, DATABASE_URL: url } });
    db = new PrismaClient({ datasources: { db: { url } } });
  }, 120_000);
  afterAll(async () => {
    await settleAfterCommit();
    await db?.$disconnect();
  });

  it("creates the restaurant and hands the Owner a full set of recovery codes, stored only as hashes", async () => {
    const r = await runFirstRun(db, input);
    expect(r.ownerEmail).toBe(input.ownerEmail);
    expect(r.starter).toBeNull();
    if (!("codes" in r.recovery)) throw new Error(`no codes: ${r.recovery.error}`);
    const codes = r.recovery.codes;
    expect(codes).toHaveLength(RECOVERY_CODE_COUNT);
    expect(new Set(codes).size).toBe(RECOVERY_CODE_COUNT);
    for (const c of codes) expect(c).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}$/);

    const owner = await db.user.findUniqueOrThrow({ where: { email: input.ownerEmail } });
    const stored = await db.recoveryCode.findMany({ where: { userId: owner.id } });
    expect(stored).toHaveLength(RECOVERY_CODE_COUNT);
    const hashes = new Set(stored.map((s) => s.codeHash));
    for (const c of codes) {
      expect(hashes.has(hashRecoveryCode(owner.id, normalizeRecoveryCode(c)!))).toBe(true);
      expect(stored.some((s) => s.codeHash.includes(c.replace(/-/g, "")))).toBe(false);
    }
    // Issuing them is audited; the audit row carries the batch, never a code.
    const audit = await db.auditLog.findFirstOrThrow({ where: { entityId: owner.id, action: "RECOVERY_CODES_GENERATED" } });
    for (const c of codes) expect(audit.after ?? "").not.toContain(c.replace(/-/g, ""));
    // The dashboard no longer asks for codes (a sole owner without a verified email is still told so).
    expect(await recoverySetupGaps(db, owner.id)).toEqual(["email_not_verified", "sole_owner"]);
  });

  it("a second first run is refused (the database is no longer empty) and leaves the Owner's codes as they were", async () => {
    const owner = await db.user.findUniqueOrThrow({ where: { email: input.ownerEmail } });
    await expect(runFirstRun(db, { ...input, ownerEmail: "other@spiceroute.example" })).rejects.toThrow();
    expect(await db.recoveryCode.count({ where: { userId: owner.id, usedAt: null } })).toBe(RECOVERY_CODE_COUNT);
    expect(await db.user.count()).toBe(1);
  });
});

describe.skipIf(pg)("redeeming a setup code", () => {
  let fresh: PrismaClient;
  beforeAll(async () => {
    const url = `file:${path.join(dir, "redeem.db").replace(/\\/g, "/")}`;
    execFileSync(process.execPath, [prismaCli, "db", "push", "--skip-generate", "--accept-data-loss"], { stdio: "ignore", env: { ...process.env, DATABASE_URL: url } });
    fresh = new PrismaClient({ datasources: { db: { url } } });
  }, 120_000);
  afterAll(async () => {
    await settleAfterCommit();
    await fresh?.$disconnect();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("sets the new password, revokes the sessions, and the same code never works twice", async () => {
    const r = await runFirstRun(fresh, input);
    if (!("codes" in r.recovery)) throw new Error(`no codes: ${r.recovery.error}`);
    const [first] = r.recovery.codes;
    await loginWithPassword(fresh, { email: input.ownerEmail, password: PASSWORD }); // a live session to revoke
    const done = await redeemRecoveryCode(fresh, { email: input.ownerEmail, code: first.toLowerCase(), newPassword: "Recovered#Owner2027" });
    expect(done.remaining).toBe(RECOVERY_CODE_COUNT - 1);
    expect(done.sessionsRevoked).toBeGreaterThanOrEqual(1);
    expect(await fresh.session.count({ where: { revokedAt: null } })).toBe(0);
    await expect(loginWithPassword(fresh, { email: input.ownerEmail, password: PASSWORD })).rejects.toThrow(/Invalid email or password/);
    await loginWithPassword(fresh, { email: input.ownerEmail, password: "Recovered#Owner2027" });
    await expect(redeemRecoveryCode(fresh, { email: input.ownerEmail, code: first, newPassword: "Another#Owner2028" })).rejects.toThrow(/do not match an owner account, or the code was already used/);
  });
});
