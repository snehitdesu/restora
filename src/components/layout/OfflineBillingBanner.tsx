"use client";

import { useEffect } from "react";
import { useQuery } from "@/lib/hooks/useApi";

/** Poll while offline: a bill taken on this counter shows in the count within this long. */
const REFRESH_MS = 15_000;
/** The banner turns urgent this long before offline billing stops at the end of the business day. */
export const DAY_END_WARNING_MS = 60 * 60_000;

type Status = { offline: boolean; pending: number; dayEndsAt: string | null };

/** "Offline billing stops at 4:00 am" in the counter's own clock. */
const timeOf = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });

/**
 * rc.10: shown on every screen while a cloud-mode counter bills offline on its own engine (the internet is down).
 * The cashier must always see that bills are being kept on this counter and what is not available until it is back.
 * UX plan §3.1: it also says how many bills wait to be sent and when offline billing stops (the end of the business
 * day), in words, and turns urgent in the last hour.
 */
export function OfflineBillingBanner({ active, outletId, now = Date.now() }: { active?: boolean; outletId?: string | null; now?: number }) {
  const q = useQuery<Status>(active && outletId ? "/api/orders/offline-counter" : null, { outletId: outletId ?? undefined });
  const reload = q.reload;
  useEffect(() => {
    if (!active || !outletId) return;
    const t = setInterval(reload, REFRESH_MS);
    return () => clearInterval(t);
  }, [active, outletId, reload]);
  if (!active) return null;
  const s = q.data?.offline ? q.data : null;
  const endsSoon = Boolean(s?.dayEndsAt && Date.parse(s.dayEndsAt) - now <= DAY_END_WARNING_MS);
  return (
    <div role="status" aria-live="polite" data-urgent={endsSoon ? "true" : "false"} className={`px-4 py-2 text-sm font-semibold ${endsSoon ? "bg-bad-600 text-white" : "bg-warn-100 text-ink-900"}`}>
      Offline billing: the internet is down. Bills are saved on this counter and sent to RESTORA cloud when it is back.
      Refunds, reports, menu and settings come back online.
      {s && (
        <span data-testid="offline-detail" className="block font-bold">
          {s.pending === 0 ? "No bills waiting yet" : `${s.pending} bill${s.pending === 1 ? "" : "s"} waiting to be sent`}
          {s.dayEndsAt ? ` · offline billing stops at ${timeOf(s.dayEndsAt)}${endsSoon ? ": reconnect or close the day soon" : ""}` : ""}
        </span>
      )}
    </div>
  );
}
