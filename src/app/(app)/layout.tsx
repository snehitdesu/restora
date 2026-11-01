import { headers } from "next/headers";
import { prisma } from "@/server/db/client";
import { PATH_HEADER, safeReturnPath } from "@/constants/auth";
import { requireShell } from "@/lib/auth/shell";
import { checkSetupRequired } from "@/lib/auth/setupCheck";
import { unreadCount } from "@/server/services/notifications";
import { visibleNav } from "@/lib/nav";
import { AppShell } from "@/components/layout/AppShell";
import { ToastProvider } from "@/components/ui/Toast";
import { ReauthProvider } from "@/components/auth/ReauthProvider";

export const dynamic = "force-dynamic";

/** Authenticated back-office shell (server): session, outlets and permission-aware navigation. */
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  // Return path for an expired / revoked session (set by middleware, validated here).
  const { shell, ctx } = await requireShell(safeReturnPath((await headers()).get(PATH_HEADER)));
  // Check if setup is required (Owner-only redirect)
  await checkSetupRequired(ctx, (await headers()).get("x-pathname") || "/dashboard");
  const unread = await unreadCount(prisma, ctx).catch(() => null);
  return (
    <ToastProvider>
      <ReauthProvider>
      <AppShell shell={shell} nav={visibleNav(new Set(shell.permissions), undefined, new Set(shell.features))} unread={unread}>
        {children}
      </AppShell>
      </ReauthProvider>
    </ToastProvider>
  );
}
