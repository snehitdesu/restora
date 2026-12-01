/**
 * Backups of the hosted database that the operator took and verified (every table recounted, file checksum
 * checked). The operator's backup script records each one as a JobRun row named OPERATOR_BACKUP_JOB after the copy is
 * verified; the owner's Backups screen shows the newest. The hosting platform's own daily backup is separate and
 * reports nothing to the app.
 */
import type { PrismaClient } from "@prisma/client";

export const OPERATOR_BACKUP_JOB = "operator_backup";
/** A verified backup older than this is shown as out of date. */
export const OPERATOR_BACKUP_MAX_AGE_DAYS = 7;

export type OperatorBackupDetail = { tables: number; rows: number; verified: boolean; latestMigration?: string };
export type OperatorBackupStatus = {
  state: "ok" | "old" | "never";
  takenAt: string | null;
  ageDays: number | null;
  tables: number | null;
  rows: number | null;
};

function parseDetail(detail: string | null): OperatorBackupDetail | null {
  try {
    const d = JSON.parse(detail ?? "") as Partial<OperatorBackupDetail>;
    return typeof d.tables === "number" && typeof d.rows === "number" ? { tables: d.tables, rows: d.rows, verified: d.verified === true, latestMigration: d.latestMigration } : null;
  } catch {
    return null;
  }
}

export async function operatorBackupStatus(db: PrismaClient, now = new Date()): Promise<OperatorBackupStatus> {
  const runs = await db.jobRun.findMany({ where: { name: OPERATOR_BACKUP_JOB, status: "SUCCESS" }, orderBy: { startedAt: "desc" }, take: 5 });
  for (const run of runs) {
    const d = parseDetail(run.detail);
    if (!d?.verified) continue;
    const ageDays = Math.floor((now.getTime() - run.startedAt.getTime()) / 86_400_000);
    return { state: ageDays > OPERATOR_BACKUP_MAX_AGE_DAYS ? "old" : "ok", takenAt: run.startedAt.toISOString(), ageDays, tables: d.tables, rows: d.rows };
  }
  return { state: "never", takenAt: null, ageDays: null, tables: null, rows: null };
}
