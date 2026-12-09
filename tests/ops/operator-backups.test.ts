/**
 * Must-do (DevOps): the owner of a hosted restaurant sees the newest backup the operator took and checked.
 * The operator's backup script records it as a JobRun named "operator_backup"; unchecked or malformed records are
 * ignored, and a checked backup older than a week is shown as old.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { prisma } from "@/server/db/client";
import { OPERATOR_BACKUP_JOB, operatorBackupStatus } from "@/server/ops/operatorBackups";

const RUN = Date.now().toString(36);
const at = (iso: string) => new Date(iso);
let made = 0;
const record = (startedAt: Date, detail: unknown, status = "SUCCESS") =>
  prisma.jobRun.create({ data: { name: OPERATOR_BACKUP_JOB, scopeKey: `test-${RUN}`, runDate: `${startedAt.toISOString()}-${RUN}-${++made}`, status, startedAt, finishedAt: startedAt, detail: typeof detail === "string" ? detail : JSON.stringify(detail) } });

beforeAll(async () => {
  await prisma.jobRun.deleteMany({ where: { name: OPERATOR_BACKUP_JOB } });
});

describe("the newest checked backup", () => {
  it("none on record", async () => {
    expect(await operatorBackupStatus(prisma, at("2026-11-30T12:00:00Z"))).toEqual({ state: "never", takenAt: null, ageDays: null, tables: null, rows: null });
  });

  it("skips failed runs, unchecked copies and broken records; shows the newest checked one", async () => {
    await record(at("2026-11-20T07:00:00Z"), { tables: 146, rows: 10000, verified: true });
    await record(at("2026-11-29T07:00:00Z"), { tables: 146, rows: 10900, verified: false });
    await record(at("2026-11-29T08:00:00Z"), "not json");
    await record(at("2026-11-29T09:00:00Z"), { tables: 146, rows: 10920, verified: true }, "FAILED");
    await record(at("2026-11-28T07:00:00Z"), { tables: 146, rows: 10461, verified: true });
    expect(await operatorBackupStatus(prisma, at("2026-11-30T12:00:00Z"))).toEqual({ state: "ok", takenAt: "2026-11-28T07:00:00.000Z", ageDays: 2, tables: 146, rows: 10461 });
  });

  it("a checked backup more than a week old is shown as old", async () => {
    const s = await operatorBackupStatus(prisma, at("2026-12-06T08:00:00Z"));
    expect(s).toMatchObject({ state: "old", ageDays: 8 });
  });
});
