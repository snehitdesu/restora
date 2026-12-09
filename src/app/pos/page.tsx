import { requireShell } from "@/lib/auth/shell";
import { OperatorBar } from "@/components/layout/OperatorBar";
import { ForbiddenPage } from "@/components/ui/States";
import { ToastProvider } from "@/components/ui/Toast";
import { ReauthProvider } from "@/components/auth/ReauthProvider";
import { PosScreen } from "@/features/pos/components/PosScreen";
import { CloudSyncBadge } from "@/features/pos/components/CloudSyncBadge";
import { LockTerminalButton } from "@/features/pos/components/LockTerminalButton";
import { SoundToggle } from "@/components/ui/SoundToggle";
import { ConnectionBanner } from "@/components/layout/ConnectionBanner";
import { OfflineBillingBanner } from "@/components/layout/OfflineBillingBanner";

export const dynamic = "force-dynamic";
export const metadata = { title: "POS — RESTORA" };

export default async function PosPage() {
  const { shell } = await requireShell("/pos");
  const has = new Set(shell.permissions);
  return (
    <ToastProvider>
      <ReauthProvider>
      <div className="flex h-screen flex-col overflow-hidden bg-ink-100">
        <OperatorBar shell={shell} title="POS">
          {shell.desktop && shell.features.includes("cloudSync") ? <CloudSyncBadge /> : null}
          <SoundToggle />
          <LockTerminalButton />
        </OperatorBar>
        <OfflineBillingBanner active={shell.offlineCounter} outletId={shell.outletId} />
        {!shell.offlineCounter && <ConnectionBanner desktop={shell.desktop} />}
        {!shell.outletId ? (
          <ForbiddenPage title="No outlet" reason="You don't have access to any active outlet." />
        ) : !has.has("order.create") ? (
          <ForbiddenPage title="POS not available" reason="Your role can't take orders at this outlet." />
        ) : (
          <PosScreen
            key={shell.outletId}
            outletId={shell.outletId}
            perms={{
              pay: has.has("payment.take"),
              modify: has.has("order.modify"),
              discount: has.has("order.discount"),
              cancel: has.has("order.cancel"),
              customerView: has.has("customer.view"),
              customerManage: has.has("customer.manage"),
              coupons: shell.features.includes("growth"),
            }}
          />
        )}
      </div>
      </ReauthProvider>
    </ToastProvider>
  );
}
