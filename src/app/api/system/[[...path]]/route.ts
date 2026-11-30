import { createRouter } from "@/server/api/router";
import { assertCan } from "@/server/auth/rbac";
import { ForbiddenError } from "@/server/db/scope";
import { backupHealth } from "@/server/ops/backupHealth";
import { z } from "zod";
import { prisma } from "@/server/db/client";
import { supportDiagnostics } from "@/server/services/supportDiagnostics";
import { operatorBackupStatus } from "@/server/ops/operatorBackups";
import { deviceHealth } from "@/server/services/deviceHealth";

export const runtime = "nodejs";

const ownerOnly = (ctx: { isSuperAdmin: boolean; isOrgWide: boolean; orgRoles: string[] }, message: string) => {
  if (!ctx.isSuperAdmin && !(ctx.isOrgWide && ctx.orgRoles.includes("OWNER"))) throw new ForbiddenError(message);
};

export const { GET, POST } = createRouter([
  // Desktop "Restore from Backup" (performed by the Electron main process, which
  // calls this with the terminal's session cookie): only an org-wide OWNER (or
  // super admin) who has JUST re-entered their password may restore. The router
  // enforces the fresh `backup.restore` grant before this handler runs.
  {
    method: "POST", path: "restore-authorization", permission: "org.manage", reauth: "backup.restore",
    handler: async ({ ctx, user }) => {
      ownerOnly(ctx, "Only the restaurant Owner can restore a backup");
      return { authorized: true, email: user.email };
    },
  },
  // Desktop "Choose Second Backup Folder…" / interval changes: a backup copy can be
  // carried out of the restaurant on a USB stick, so only the Owner, with a fresh
  // password confirmation, may decide where copies go.
  {
    method: "POST", path: "backup-settings-authorization", permission: "org.manage", reauth: "backup.settings",
    handler: async ({ ctx, user }) => {
      ownerOnly(ctx, "Only the restaurant Owner can change where backups are kept");
      return { authorized: true, email: user.email };
    },
  },
  // Backup health (last success, next due, locations, failures) for whoever runs the
  // outlet: Owner, Admin, Area Manager, Manager. Cashiers, kitchen and captains are refused.
  // One-click support report: counts, states and trimmed error texts, no personal data or secrets.
  {
    method: "GET", path: "diagnostics", permission: "outlet.manage",
    handler: ({ ctx, query }) => supportDiagnostics(prisma, ctx, z.object({ outletId: z.string().min(1) }).parse(query).outletId),
  },
  {
    method: "GET", path: "backup-status", permission: "outlet.manage",
    handler: async ({ ctx }) => {
      assertCan(ctx, "outlet.manage");
      return backupHealth();
    },
  },
  // Printers, print stations, linked desktops and tills at one outlet, problems first (Printers screen, dashboard).
  {
    method: "GET", path: "device-health", permission: "outlet.manage",
    handler: ({ ctx, query }) => deviceHealth(prisma, ctx, z.object({ outletId: z.string().min(1) }).parse(query).outletId),
  },
  // The hosted restaurant: the newest backup the operator took and verified (Backups screen).
  {
    method: "GET", path: "hosted-backup-status", permission: "outlet.manage",
    handler: async ({ ctx }) => {
      assertCan(ctx, "outlet.manage");
      return operatorBackupStatus(prisma);
    },
  },
]);
