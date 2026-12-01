// @vitest-environment jsdom
/** Backup banner and Backups screen (RESTORA Desktop): visible to Owners / Managers when action is needed, never to cashiers. */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import { BackupHealthBanner, BackupsScreen } from "@/features/backoffice/backups";
import type { BackupHealth } from "@/server/ops/backupHealth";
import { gets, installFetch, renderAs, state, teardown } from "./harness";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }), usePathname: () => "/dashboard" }));
beforeEach(installFetch);
afterEach(teardown);

const PATH = "/api/system/backup-status";
const health = (over: Partial<BackupHealth> = {}): BackupHealth => ({
  state: "ok", lastSuccessAt: "2026-10-26T06:30:00.000Z", lastFile: "aharos-20261026-120000-auto.db", lastSizeBytes: 3_145_728, lastFailureAt: null, lastError: null,
  nextDueAt: "2026-10-26T10:30:00.000Z", intervalHours: 4, backupDir: "C:\\Users\\Asha\\AppData\\Roaming\\Aharos\\backups",
  secondary: { state: "ok", dir: "E:\\RESTORA", lastSuccessAt: "2026-10-26T06:30:00.000Z", lastFailureAt: null, lastError: null }, actionNeeded: null, ...over,
});

describe("backup banner", () => {
  it("a manager on the desktop sees a failed backup, what to do, and a link to the details", async () => {
    state.routes = { [`GET ${PATH}`]: () => health({ state: "failed", lastFailureAt: "2026-10-26T07:00:00.000Z", lastError: "SQLITE_FULL", actionNeeded: "The last backup failed. Choose RESTORA → Back Up Now." }) };
    renderAs(<BackupHealthBanner shell={{ desktop: true, permissions: ["outlet.manage", "order.view"] }} />, ["outlet.manage"], { desktop: true });
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Backups need attention.");
    expect(alert).toHaveTextContent("Choose RESTORA → Back Up Now.");
    expect(screen.getByRole("link", { name: "Backup details" })).toHaveAttribute("href", "/settings/backups");
    // A background poll: it does not keep an idle session alive.
    expect(gets(PATH)[0].headers["x-aharos-background"]).toBe("1");
  });

  it("an unplugged backup drive is a warning about the drive, not about the local backups", async () => {
    state.routes = { [`GET ${PATH}`]: () => health({ secondary: { state: "failed", dir: "E:\\RESTORA", lastSuccessAt: null, lastFailureAt: "2026-10-26T06:30:00.000Z", lastError: "not available" }, actionNeeded: "The copy to the backup drive failed. Plug in the backup drive, then choose RESTORA → Back Up Now." }) };
    renderAs(<BackupHealthBanner shell={{ desktop: true, permissions: ["outlet.manage"] }} />, ["outlet.manage"], { desktop: true });
    expect(await screen.findByRole("alert")).toHaveTextContent("The backup drive needs attention.");
  });

  it("shows nothing when backups are working, or while the first one is scheduled", async () => {
    for (const h of [health(), health({ state: "pending", lastSuccessAt: null, secondary: { state: "not-configured", dir: null, lastSuccessAt: null, lastFailureAt: null, lastError: null } })]) {
      state.calls = [];
      state.routes = { [`GET ${PATH}`]: () => h };
      const { unmount } = renderAs(<BackupHealthBanner shell={{ desktop: true, permissions: ["outlet.manage"] }} />, ["outlet.manage"], { desktop: true });
      await waitFor(() => expect(gets(PATH)).toHaveLength(1));
      expect(screen.queryByRole("alert")).toBeNull();
      unmount();
    }
  });

  it("cashiers and the hosted website never ask for backup status", async () => {
    state.routes = { [`GET ${PATH}`]: () => health({ state: "failed", actionNeeded: "x" }) };
    renderAs(<BackupHealthBanner shell={{ desktop: true, permissions: ["order.create", "payment.take"] }} />, ["order.create", "payment.take"], { desktop: true });
    renderAs(<BackupHealthBanner shell={{ desktop: false, permissions: ["outlet.manage"] }} />, ["outlet.manage"]);
    await new Promise((r) => setTimeout(r, 50));
    expect(gets(PATH)).toHaveLength(0);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("Backups screen", () => {
  it("shows the last and next backup, the folders, the failure and the action", async () => {
    state.routes = { [`GET ${PATH}`]: () => health({ state: "failed", lastFailureAt: "2026-10-26T07:00:00.000Z", lastError: "SQLITE_FULL: disk is full", actionNeeded: "The last backup failed. Choose RESTORA → Back Up Now." }) };
    renderAs(<BackupsScreen />, ["outlet.manage"], { desktop: true });
    expect(await screen.findByText("Last backup failed")).toBeInTheDocument();
    expect(screen.getByText("aharos-20261026-120000-auto.db · 3.0 MB")).toBeInTheDocument();
    expect(screen.getByText(/Every 4 hours while RESTORA is open/)).toBeInTheDocument();
    expect(screen.getByText("C:\\Users\\Asha\\AppData\\Roaming\\Aharos\\backups")).toBeInTheDocument();
    expect(screen.getByText("SQLITE_FULL: disk is full")).toBeInTheDocument();
    expect(screen.getByText("E:\\RESTORA")).toBeInTheDocument();
    expect(screen.getByText("The last backup failed. Choose RESTORA → Back Up Now.")).toBeInTheDocument();
  });

  it("says plainly when no backup drive is set up", async () => {
    state.routes = { [`GET ${PATH}`]: () => health({ secondary: { state: "not-configured", dir: null, lastSuccessAt: null, lastFailureAt: null, lastError: null } }) };
    renderAs(<BackupsScreen />, ["outlet.manage"], { desktop: true });
    expect(await screen.findByText("Not set up")).toBeInTheDocument();
    expect(screen.getByText(/on this computer's disk only/)).toBeInTheDocument();
    expect(screen.getByText("Nothing. Backups are working.")).toBeInTheDocument();
  });

  it("on the hosted website a manager sees the newest checked backup, not the desktop status", async () => {
    state.routes = { "GET /api/system/hosted-backup-status": () => ({ state: "ok", takenAt: "2026-11-30T07:05:33.000Z", ageDays: 0, tables: 146, rows: 10930 }) };
    renderAs(<BackupsScreen />, ["outlet.manage"]);
    expect(await screen.findByText("Up to date")).toBeInTheDocument();
    expect(screen.getByText("146 tables, 10,930 rows")).toBeInTheDocument();
    expect(screen.getByText("Today")).toBeInTheDocument();
    expect(screen.getByText(/backs up the live database every day/)).toBeInTheDocument();
    expect(gets(PATH)).toHaveLength(0);
  });

  it("on the hosted website an old or missing checked backup says to ask support", async () => {
    state.routes = { "GET /api/system/hosted-backup-status": () => ({ state: "never", takenAt: null, ageDays: null, tables: null, rows: null }) };
    renderAs(<BackupsScreen />, ["outlet.manage"]);
    expect(await screen.findByText("None on record")).toBeInTheDocument();
    expect(screen.getByText(/No checked backup is on record yet/)).toBeInTheDocument();
    expect(screen.getByText(/Ask RESTORA support to take one this week/)).toBeInTheDocument();
  });
});
