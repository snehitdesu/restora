import { headers } from "next/headers";
import { prisma } from "@/server/db/client";
import { PATH_HEADER, safeReturnPath } from "@/constants/auth";
import { requireShell } from "@/lib/auth/shell";
import { unreadCount } from "@/server/services/notifications";
import { withKitchenDisplay, visibleNav } from "@/lib/nav";
import { AppShell } from "@/components/layout/AppShell";
import { ToastProvider } from "@/components/ui/Toast";
import { ReauthProvider } from "@/components/auth/ReauthProvider";

export const dynamic = "force-dynamic";

/** Authenticated back-office shell (server): session, outlets and permission-aware navigation. */
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  // Return path for an expired / revoked session (set by middleware, validated here).
  const { shell, ctx } = await requireShell(safeReturnPath((await headers()).get(PATH_HEADER)));
  // The owner-onboarding redirect is NOT done here: a redirect() thrown by this shared layout during a client
  // navigation (e.g. sign-in → /dashboard) left the shell empty on /setup until a reload. Pages do it instead,
  // through gated() (lib/auth/gate.tsx) and the dashboard page.
  const unread = await unreadCount(prisma, ctx).catch(() => null);
  return (
    <ToastProvider>
      <ReauthProvider>
      <AppShell shell={shell} nav={withKitchenDisplay(visibleNav(new Set(shell.permissions), undefined, new Set(shell.features)), shell.outlets.find((o) => o.id === shell.outletId)?.kdsEnabled ?? true)} unread={unread}>
        {children}
      </AppShell>
      </ReauthProvider>
    </ToastProvider>
  );
}
