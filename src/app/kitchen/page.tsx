import { requireShell } from "@/lib/auth/shell";
import { OperatorBar } from "@/components/layout/OperatorBar";
import { ForbiddenPage } from "@/components/ui/States";
import { ToastProvider } from "@/components/ui/Toast";
import { ReauthProvider } from "@/components/auth/ReauthProvider";
import { KitchenScreen } from "@/features/kitchen/components/KitchenScreen";
import { ConnectionBanner } from "@/components/layout/ConnectionBanner";

export const dynamic = "force-dynamic";
export const metadata = { title: "Kitchen — RESTORA" };

export default async function KitchenPage() {
  const { shell } = await requireShell("/kitchen");
  const has = new Set(shell.permissions);
  return (
    <ToastProvider>
      <ReauthProvider>
      <div className="flex h-screen flex-col overflow-hidden bg-ink-100">
        <OperatorBar shell={shell} title="Kitchen display" />
        <ConnectionBanner desktop={shell.desktop} />
        {!shell.outletId ? (
          <ForbiddenPage title="No outlet" reason="You don't have access to any active outlet." />
        ) : !has.has("kot.view") ? (
          <ForbiddenPage title="Kitchen display not available" reason="Your role can't view kitchen tickets at this outlet." />
        ) : shell.outlets.find((o) => o.id === shell.outletId)?.kdsEnabled === false ? (
          <ForbiddenPage title="Kitchen display is turned off at this outlet" reason="Kitchen tickets print on the kitchen printer and close by themselves when the bill is paid. A manager can turn the kitchen display on under Settings → Outlets." />
        ) : (
          <KitchenScreen key={shell.outletId} outletId={shell.outletId} canUpdate={has.has("kot.update")} />
        )}
      </div>
      </ReauthProvider>
    </ToastProvider>
  );
}
