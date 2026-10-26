/**
 * Backup health for Owners and Managers (src/server/ops/backupHealth.ts) and its route:
 * every state the desktop scheduler can leave behind, "unknown" (never "ok") for a status
 * that cannot be read, the backup drive's own state, and who may see it.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { prisma } from "@/server/db/client";
import { assessBackupHealth, backupHealth } from "@/server/ops/backupHealth";
import { checkBackupFreshness } from "@/server/ops/worker";
import { call, sessionFor } from "../api/routeSupport";
import * as System from "@/app/api/system/[[...path]]/route";

const NOW = new Date("2026-10-26T12:00:00Z");
const iso = (msAgo: number) => new Date(NOW.getTime() - msAgo).toISOString();
const H = 3600_000;
const status = (over: Record<string, unknown> = {}) => ({ version: 1, updatedAt: iso(0), intervalHours: 4, backupDir: "C:\\Users\\Asha\\AppData\\Roaming\\Aharos\\backups", ...over });

describe("assessBackupHealth", () => {
  it("ok: a recent success and the next backup not yet due; nothing to do", () => {
    const h = assessBackupHealth(status({ lastSuccessAt: iso(1 * H), lastFile: "a.db", lastSizeBytes: 5_000_000, nextDueAt: iso(-3 * H) }), NOW);
    expect(h).toMatchObject({ state: "ok", lastSuccessAt: iso(1 * H), lastFile: "a.db", lastSizeBytes: 5_000_000, nextDueAt: iso(-3 * H), intervalHours: 4, actionNeeded: null });
    expect(h.secondary.state).toBe("not-configured");
  });

  it("failed: the last attempt failed after the last success; says what to do", () => {
    const h = assessBackupHealth(status({ lastSuccessAt: iso(5 * H), lastFailureAt: iso(1 * H), lastError: "SQLITE_FULL", nextDueAt: iso(-15 * 60_000) }), NOW);
    expect(h.state).toBe("failed");
    expect(h.lastError).toBe("SQLITE_FULL");
    expect(h.actionNeeded).toMatch(/Back Up Now/);
    // A success after the failure clears it.
    expect(assessBackupHealth(status({ lastSuccessAt: iso(10_000), lastFailureAt: iso(1 * H), nextDueAt: iso(-4 * H) }), NOW).state).toBe("ok");
  });

  it("overdue: the next due time passed more than 30 minutes ago (the scheduler stopped)", () => {
    expect(assessBackupHealth(status({ lastSuccessAt: iso(5 * H), nextDueAt: iso(31 * 60_000) }), NOW).state).toBe("overdue");
    expect(assessBackupHealth(status({ lastSuccessAt: iso(5 * H), nextDueAt: iso(29 * 60_000) }), NOW).state).toBe("ok");
    // No due time recorded (the hosted backup script): the 26-hour age rule.
    expect(assessBackupHealth({ lastSuccessAt: iso(27 * H) }, NOW).state).toBe("overdue");
    expect(assessBackupHealth({ lastSuccessAt: iso(25 * H) }, NOW).state).toBe("ok");
  });

  it("pending: a new install whose first backup is scheduled; unknown: no backup and no schedule", () => {
    expect(assessBackupHealth(status({ nextDueAt: iso(-30_000) }), NOW)).toMatchObject({ state: "pending", actionNeeded: null });
    expect(assessBackupHealth(status(), NOW)).toMatchObject({ state: "unknown", actionNeeded: expect.stringMatching(/No backup/) });
  });

  it("a status that cannot be read is unknown, never ok", () => {
    for (const bad of [undefined, "text", 42, [], { version: 2, lastSuccessAt: iso(60_000) }]) {
      const h = assessBackupHealth(bad, NOW);
      expect(h.state, JSON.stringify(bad)).toBe("unknown");
      expect(h.actionNeeded).toBeTruthy();
    }
    expect(assessBackupHealth(null, NOW).state).toBe("unconfigured");
  });

  it("backup drive: ok, failed, never copied, and stale after 7 days, each with the action to take", () => {
    const base = { lastSuccessAt: iso(1 * H), nextDueAt: iso(-3 * H) };
    const drive = (s: Record<string, unknown>) => assessBackupHealth(status({ ...base, secondary: { dir: "E:\\RESTORA", ...s } }), NOW);
    expect(drive({ lastSuccessAt: iso(1 * H) })).toMatchObject({ state: "ok", actionNeeded: null, secondary: { state: "ok", dir: "E:\\RESTORA" } });
    const failed = drive({ lastSuccessAt: iso(2 * 24 * H), lastFailureAt: iso(1 * H), lastError: "not available" });
    expect(failed).toMatchObject({ state: "ok", secondary: { state: "failed", lastError: "not available" }, actionNeeded: expect.stringMatching(/Plug in the backup drive/) });
    expect(drive({}).secondary.state).toBe("never");
    expect(drive({ lastSuccessAt: iso(8 * 24 * H) })).toMatchObject({ secondary: { state: "stale" }, actionNeeded: expect.stringMatching(/no recent copy/) });
    // A local failure's action comes first.
    expect(assessBackupHealth(status({ ...base, lastFailureAt: iso(60_000), secondary: { dir: "E:\\RESTORA", lastFailureAt: iso(60_000) } }), NOW).actionNeeded).toMatch(/last backup failed/);
  });
});

describe("backupHealth / checkBackupFreshness read BACKUP_STATUS_FILE", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "restora-backup-health-"));
  const file = path.join(dir, "backup-status.json");
  afterEach(() => vi.unstubAllEnvs());
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("unconfigured without the variable; unknown for a missing or half-written file", async () => {
    vi.stubEnv("BACKUP_STATUS_FILE", "");
    expect((await backupHealth(NOW)).state).toBe("unconfigured");
    vi.stubEnv("BACKUP_STATUS_FILE", file);
    expect((await backupHealth(NOW)).state).toBe("unknown");
    fs.writeFileSync(file, "{ \"version\": 1, \"lastSucc");
    expect((await backupHealth(NOW)).state).toBe("unknown");
    fs.writeFileSync(file, JSON.stringify(status({ lastSuccessAt: iso(H), nextDueAt: iso(-3 * H) })));
    expect((await backupHealth(NOW)).state).toBe("ok");
  });

  it("the worker trusts a schedule that is not overdue (app just started after a closed weekend)", async () => {
    vi.stubEnv("BACKUP_STATUS_FILE", file);
    fs.writeFileSync(file, JSON.stringify(status({ lastSuccessAt: iso(60 * H), nextDueAt: iso(-30_000) })));
    expect(await checkBackupFreshness(NOW)).toBe("ok");
    fs.writeFileSync(file, JSON.stringify(status({ lastSuccessAt: iso(60 * H), nextDueAt: iso(2 * H) })));
    expect(await checkBackupFreshness(NOW)).toBe("stale");
  });
});

describe("GET /api/system/backup-status", () => {
  let orgId: string, outletId: string;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "restora-backup-route-"));
  beforeAll(async () => {
    const run = Date.now().toString(36);
    orgId = (await prisma.organization.create({ data: { name: `Backup Health ${run}` } })).id;
    outletId = (await prisma.outlet.create({ data: { organizationId: orgId, code: `BH${run}`, name: "BH" } })).id;
    const file = path.join(dir, "backup-status.json");
    fs.writeFileSync(file, JSON.stringify(status({ lastSuccessAt: new Date(Date.now() - H).toISOString(), lastFailureAt: new Date().toISOString(), lastError: "disk full", nextDueAt: new Date(Date.now() + 15 * 60_000).toISOString() })));
    vi.stubEnv("BACKUP_STATUS_FILE", file);
  });
  afterAll(() => {
    vi.unstubAllEnvs();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it.each([["OWNER", null], ["MANAGER", "outlet"]] as const)("%s sees the health, including a failure", async (role, scope) => {
    const session = await sessionFor(orgId, role, scope ? outletId : null);
    const r = await call(System, "GET", "backup-status", { session });
    expect(r.status).toBe(200);
    expect(r.json.data).toMatchObject({ state: "failed", lastError: "disk full", backupDir: expect.stringContaining("backups") });
  });

  it.each(["CASHIER", "KITCHEN", "CAPTAIN", "STORE", "ACCOUNTANT"])("%s is refused (no technical details for counter and kitchen staff)", async (role) => {
    const session = await sessionFor(orgId, role, outletId);
    const r = await call(System, "GET", "backup-status", { session });
    expect(r.status).toBe(403);
    expect(JSON.stringify(r.json)).not.toContain("disk full");
  });

  it("needs a session", async () => {
    expect((await call(System, "GET", "backup-status")).status).toBe(401);
  });
});
