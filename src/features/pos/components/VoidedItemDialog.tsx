"use client";

/**
 * A manager takes an item the kitchen voided off the bill (billing rule 2026-10-25, orders.ts removeVoidedItem).
 * The server asks for a fresh password ("order.void_item"); the ReauthProvider prompts for it and retries.
 * "Already made" writes the item's ingredients off as waste, once; otherwise nothing leaves stock.
 */
import { useState } from "react";
import { api, describeError } from "@/lib/api/client";
import { formatMoney, formatQty } from "@/lib/format";
import type { OrderItemDTO } from "@/features/pos/types";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { useToast } from "@/components/ui/Toast";

export function VoidedItemDialog({ item, onClose, onChanged }: { item: OrderItemDTO; onClose: () => void; onChanged: () => Promise<unknown> }) {
  const toast = useToast();
  const [reason, setReason] = useState("");
  const [wasted, setWasted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready = reason.trim().length >= 3;

  async function remove() {
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/orders/items/${item.id}/remove-voided`, { method: "POST", body: { reason: reason.trim(), wasted } });
      await onChanged();
      toast.show(`${item.name} removed from the bill${wasted ? "; ingredients recorded as waste" : ""}`, "ok");
      onClose();
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title="Remove voided item from the bill"
      description={`${formatQty(item.qty)} × ${item.name} · ${formatMoney(item.lineTotal)}. The kitchen voided this item. A manager's password is needed.`}
      size="sm"
      footer={
        <>
          <Button onClick={onClose}>Keep on bill</Button>
          <Button variant="danger" onClick={() => void remove()} loading={busy} disabled={!ready}>Remove from bill</Button>
        </>
      }
    >
      <label className="block text-sm">
        Reason (required)
        <input id="void-item-reason" name="reason" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} data-autofocus className="mt-1 h-10 w-full rounded-md border border-ink-300 px-3 text-sm" />
      </label>
      <label className="mt-3 flex items-start gap-2 text-sm text-ink-700">
        <input type="checkbox" checked={wasted} onChange={(e) => setWasted(e.target.checked)} className="mt-0.5 h-4 w-4" />
        <span>The food was already made: record its ingredients as waste</span>
      </label>
      {error && <p role="alert" className="mt-3 text-sm text-bad-600">{error}</p>}
    </Dialog>
  );
}
