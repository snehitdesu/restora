"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api/client";
import { Badge } from "@/components/ui/Badge";
import { ActionButton } from "@/components/ui/Confirm";

/**
 * One tap to stop (or resume) guest ordering and table requests at this outlet during a rush or an outage.
 * Staff ordering is not affected. No password is asked: it is reversible and changes no money or stock.
 */
export function OnlineOrderingSwitch({ outletId, initialPaused }: { outletId: string; initialPaused: boolean }) {
  const router = useRouter();
  const [paused, setPaused] = useState(initialPaused);
  return (
    <section aria-label="Online ordering" data-testid="online-ordering-switch" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-ink-200 bg-paper px-4 py-3">
      <div>
        <p className="text-sm font-medium text-ink-900">
          Guest ordering and table requests{" "}
          {paused ? <Badge tone="warn">Paused</Badge> : <Badge tone="ok">On</Badge>}
        </p>
        <p className="text-xs text-ink-500">
          {paused ? "Guests see that ordering is paused. Staff can still take orders." : "Guests can order from the QR page and ask for a table. Pause it if the kitchen is overwhelmed or something is wrong."}
        </p>
      </div>
      <ActionButton
        size="sm"
        variant={paused ? "success" : "secondary"}
        action={async () => {
          const next = !paused;
          await api<{ paused: boolean }>(`/api/master/outlets/${outletId}/online-pause`, { method: "POST", body: { paused: next } });
          setPaused(next);
        }}
        success={paused ? "Guest ordering is back on" : "Guest ordering paused"}
        onDone={() => router.refresh()}
      >
        {paused ? "Resume" : "Pause"}
      </ActionButton>
    </section>
  );
}
