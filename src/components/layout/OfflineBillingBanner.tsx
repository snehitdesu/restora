/**
 * rc.10: shown on every screen while a cloud-mode counter bills offline on its own engine (the internet is down).
 * The cashier must always see that bills are being kept on this counter and what is not available until it is back.
 */
export function OfflineBillingBanner({ active }: { active?: boolean }) {
  if (!active) return null;
  return (
    <div role="status" aria-live="polite" className="bg-warn-100 px-4 py-2 text-sm font-semibold text-ink-900">
      Offline billing: the internet is down. Bills are saved on this counter and sent to RESTORA cloud when it is back.
      Refunds, reports, menu and settings come back online.
    </div>
  );
}
