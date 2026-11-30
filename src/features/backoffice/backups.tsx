"use client";

/**
 * Backup health in RESTORA Desktop (Owner / Manager): a banner on every back-office
 * page while something needs attention, and the Backups screen with the details.
 * The desktop app takes the backups (RESTORA menu); the server only reports their
 * status (GET /api/system/backup-status, outlet.manage). Cashiers and kitchen staff
 * never see either.
 */
import { useEffect, useState } from "react";
import Link from "next/link";
import { api } from "@/lib/api/client";
import { BACKGROUND_HEADER } from "@/constants/auth";
import { createPoller } from "@/lib/polling";
import { formatDateTime } from "@/lib/format";
import type { ShellData } from "@/lib/auth/shell";
import { useShell } from "@/lib/shellContext";
import { Icon } from "@/components/ui/Icon";
import { Badge } from "@/components/ui/Badge";
import { Card, PageHeader } from "@/components/ui/Page";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/States";
import type { BackupHealth } from "@/server/ops/backupHealth";
import type { OperatorBackupStatus } from "@/server/ops/operatorBackups";
import { useQuery } from "@/lib/hooks/useApi";

const POLL_MS = 5 * 60 * 1000;

export const canSeeBackups = (shell: Pick<ShellData, "desktop" | "permissions">) => shell.desktop && shell.permissions.includes("outlet.manage");

/** Does the health need someone to act (the banner shows)? */
export function needsAttention(h: BackupHealth): boolean {
  return h.state === "failed" || h.state === "overdue" || h.state === "unknown" || h.secondary.state === "failed" || h.secondary.state === "stale" || h.secondary.state === "never";
}

function useBackupHealth(enabled: boolean) {
  const [health, setHealth] = useState<BackupHealth | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const p = createPoller<BackupHealth>({
      intervalMs: POLL_MS,
      fetch: (signal) => api<BackupHealth>("/api/system/backup-status", { signal, headers: { [BACKGROUND_HEADER]: "1" } }),
      onData: (h) => {
        setHealth(h);
        setError(null);
      },
      onError: setError,
    });
    p.start();
    return () => p.stop();
  }, [enabled, tick]);
  return { health, error, reload: () => setTick((t) => t + 1) };
}

/** Top-of-page banner for Owners and Managers on the desktop app; nothing for anyone else or when all is well. */
export function BackupHealthBanner({ shell }: { shell: Pick<ShellData, "desktop" | "permissions"> }) {
  const enabled = canSeeBackups(shell);
  const { health } = useBackupHealth(enabled);
  if (!enabled || !health || !needsAttention(health)) return null;
  const local = health.state === "failed" || health.state === "overdue" || health.state === "unknown";
  return (
    <div role="alert" className={`print:hidden mb-4 flex flex-wrap items-start gap-3 rounded-md border px-3 py-2 text-sm ${local ? "border-bad-200 bg-bad-50 text-bad-800" : "border-warn-200 bg-warn-50 text-warn-800"}`}>
      <Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0" />
      <p className="min-w-0 flex-1">
        <strong className="font-semibold">{local ? "Backups need attention." : "The backup drive needs attention."}</strong> {health.actionNeeded}
      </p>
      <Link href="/settings/backups" className="shrink-0 font-medium underline underline-offset-2">Backup details</Link>
    </div>
  );
}

const STATE: Record<BackupHealth["state"], { label: string; tone: "ok" | "warn" | "bad" | "neutral" }> = {
  ok: { label: "Backed up", tone: "ok" },
  pending: { label: "First backup scheduled", tone: "neutral" },
  failed: { label: "Last backup failed", tone: "bad" },
  overdue: { label: "Backups have stopped", tone: "bad" },
  unknown: { label: "Status unknown", tone: "bad" },
  unconfigured: { label: "Not managed here", tone: "neutral" },
};
const DRIVE: Record<BackupHealth["secondary"]["state"], { label: string; tone: "ok" | "warn" | "bad" | "neutral" }> = {
  ok: { label: "Copied", tone: "ok" },
  failed: { label: "Last copy failed", tone: "bad" },
  stale: { label: "No copy for over a week", tone: "warn" },
  never: { label: "No copy yet", tone: "warn" },
  "not-configured": { label: "Not set up", tone: "warn" },
};

const mb = (bytes: number | null) => (bytes == null ? "" : ` · ${(bytes / 1024 / 1024).toFixed(1)} MB`);

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-1 border-t border-ink-100 py-2 first:border-t-0 sm:grid-cols-[14rem_1fr]">
      <dt className="text-sm text-ink-500">{label}</dt>
      <dd className="min-w-0 break-words text-sm text-ink-900">{children}</dd>
    </div>
  );
}

const HOSTED: Record<OperatorBackupStatus["state"], { label: string; tone: "ok" | "warn" | "bad" }> = {
  ok: { label: "Up to date", tone: "ok" },
  old: { label: "Over a week old", tone: "warn" },
  never: { label: "None on record", tone: "bad" },
};

/** The hosted restaurant: what the hosting platform does, and the newest backup the operator took and checked. */
function HostedBackups({ tz }: { tz?: string }) {
  const q = useQuery<OperatorBackupStatus>("/api/system/hosted-backup-status");
  if (q.error) return <ErrorState error={q.error} onRetry={q.reload} />;
  if (!q.data) return <LoadingState />;
  const b = q.data;
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card title="Checked backup" actions={<Badge tone={HOSTED[b.state].tone}>{HOSTED[b.state].label}</Badge>}>
        {b.takenAt ? (
          <dl>
            <Row label="Taken">{formatDateTime(b.takenAt, tz)}{b.ageDays !== null && <span className="block text-xs text-ink-500">{b.ageDays === 0 ? "Today" : `${b.ageDays} day${b.ageDays === 1 ? "" : "s"} ago`}</span>}</Row>
            <Row label="What it holds">{b.tables} tables, {b.rows?.toLocaleString("en-IN")} rows</Row>
            <Row label="Checked">Every table counted again and the file&apos;s checksum confirmed</Row>
          </dl>
        ) : (
          <p className="text-sm text-ink-700">No checked backup is on record yet. Ask RESTORA support to take one.</p>
        )}
      </Card>
      <Card title="How the data is kept safe">
        <p className="text-sm text-ink-800">The hosting platform backs up the live database every day.</p>
        <p className="mt-2 text-sm text-ink-800">Before every update to RESTORA, and at least once a week, RESTORA support also takes its own copy of the data and checks that it is complete. The newest one is shown here.</p>
        {b.state !== "ok" && <p className="mt-2 text-sm text-warn-600">The checked backup is not recent. Ask RESTORA support to take one this week.</p>}
      </Card>
    </div>
  );
}

export function BackupsScreen() {
  const shell = useShell();
  const enabled = shell.desktop && shell.can("outlet.manage");
  const { health: h, error, reload } = useBackupHealth(enabled);
  const tz = shell.outlet?.timezone;
  const when = (v: string | null) => (v ? formatDateTime(v, tz) : "Never");
  return (
    <>
      <PageHeader title="Backups" subtitle={shell.desktop ? "Copies of the restaurant's data, taken automatically while RESTORA is open" : "Copies of the restaurant's data"} />
      {!shell.desktop ? (
        shell.can("outlet.manage") ? <HostedBackups tz={tz} /> : <EmptyState title="Backups are managed by the server" hint="The restaurant's owner and managers can see when the data was last backed up." icon="shield" />
      ) : error ? <ErrorState error={error} onRetry={reload} /> : !h ? <LoadingState /> : (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card title="This computer" actions={<Badge tone={STATE[h.state].tone}>{STATE[h.state].label}</Badge>}>
            <dl>
              <Row label="Last successful backup">{when(h.lastSuccessAt)}{h.lastFile && <span className="block text-xs text-ink-500">{h.lastFile}{mb(h.lastSizeBytes)}</span>}</Row>
              <Row label="Next automatic backup">{h.nextDueAt ? when(h.nextDueAt) : "When RESTORA next starts"}{h.intervalHours && <span className="block text-xs text-ink-500">Every {h.intervalHours} hours while RESTORA is open, and when it is closed</span>}</Row>
              <Row label="Backups folder">{h.backupDir ?? "Unknown"}</Row>
              {h.lastFailureAt && <Row label="Last failure">{when(h.lastFailureAt)}{h.lastError && <span className="block text-xs text-bad-700">{h.lastError}</span>}</Row>}
            </dl>
          </Card>
          <Card title="Backup drive (off this computer)" actions={<Badge tone={DRIVE[h.secondary.state].tone}>{DRIVE[h.secondary.state].label}</Badge>}>
            {h.secondary.state === "not-configured" ? (
              <p className="text-sm text-ink-700">Every backup is on this computer&apos;s disk only. If the disk fails or the computer is stolen, the backups go with it. The Owner can choose a folder on a USB drive or an external disk: RESTORA menu → Backup Settings (Owner) → Choose Backup Drive Folder.</p>
            ) : (
              <dl>
                <Row label="Folder">{h.secondary.dir}</Row>
                <Row label="Last copy">{when(h.secondary.lastSuccessAt)}</Row>
                {h.secondary.lastFailureAt && <Row label="Last failed copy">{when(h.secondary.lastFailureAt)}{h.secondary.lastError && <span className="block text-xs text-bad-700">{h.secondary.lastError}</span>}</Row>}
              </dl>
            )}
          </Card>
          <Card title="What to do" className="lg:col-span-2">
            <p className="text-sm text-ink-800">{h.actionNeeded ?? "Nothing. Backups are working."}</p>
            <p className="mt-2 text-xs text-ink-500">Back Up Now, Backup Status, Restore and the backup drive are in the RESTORA menu at the top of the window. Restoring and changing backup settings need the Owner&apos;s password.</p>
          </Card>
        </div>
      )}
    </>
  );
}
