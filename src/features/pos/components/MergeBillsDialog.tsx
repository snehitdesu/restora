"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api, describeError } from "@/lib/api/client";
import type { OrderDTO } from "@/features/pos/types";
import { formatMoney } from "@/lib/format";
import { Dialog } from "@/components/ui/Dialog";
import { Button } from "@/components/ui/Button";
import { LoadingState, ErrorState, EmptyState } from "@/components/ui/States";

type Candidate = { id: string; status: string; total: string | number; tableId: string | null; table: { code: string } | null; items: Array<{ id: string }>; heldLabel?: string | null };

/**
 * Fold another running bill into this one (POST /api/orders/:id/merge, orderOps.mergeOrders): its lines and kitchen
 * tickets move over, this bill is repriced, the other one closes with a note saying where it went. The server refuses
 * a bill that is already billed, holds a payment, a coupon or a discount. Bills at the same table are listed first.
 */
export function MergeBillsDialog({ order, outletId, onClose, onMerged }: { order: OrderDTO; outletId: string; onClose: () => void; onMerged: (merged: OrderDTO) => void }) {
  const [candidates, setCandidates] = useState<Candidate[] | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const { items } = await api<{ items: Candidate[] }>("/api/orders", { query: { outletId, active: "true", take: 100 } });
      const others = items.filter((o) => o.id !== order.id && o.status !== "BILLED");
      others.sort((a, b) => Number(b.tableId === order.tableId && order.tableId !== null) - Number(a.tableId === order.tableId && order.tableId !== null));
      setCandidates(others);
    } catch (e) {
      setLoadError(e);
    }
  }, [outletId, order.id, order.tableId]);
  useEffect(() => void load(), [load]);

  const ref = (id: string) => id.slice(-6).toUpperCase();

  async function merge() {
    if (!picked || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      // Asking again after it worked returns the merged bill (the server recognises the earlier merge).
      const r = await api<{ order: OrderDTO }>(`/api/orders/${order.id}/merge`, { method: "POST", body: { fromOrderId: picked } });
      onMerged(r.order);
    } catch (e) {
      setError(describeError(e));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      onClose={busy ? () => undefined : onClose}
      title="Merge bills"
      description={`Bring another bill into order #${ref(order.id)} (${formatMoney(order.total)})`}
      size="md"
      footer={<Button variant="primary" size="lg" onClick={() => void merge()} disabled={!picked} loading={busy}>Merge into this bill</Button>}
    >
      {loadError ? (
        <ErrorState error={loadError} onRetry={load} compact />
      ) : !candidates ? (
        <LoadingState label="Loading open bills…" />
      ) : candidates.length === 0 ? (
        <EmptyState title="No other open bill" hint="Only running bills that have not asked for the bill can be merged." />
      ) : (
        <div className="space-y-3">
          <div role="radiogroup" aria-label="Bill to merge in" className="max-h-80 space-y-1 overflow-y-auto">
            {candidates.map((c) => (
              <button
                key={c.id}
                type="button"
                role="radio"
                aria-checked={picked === c.id}
                onClick={() => setPicked(c.id)}
                className={`flex w-full items-center justify-between rounded-md border px-3 py-2 text-left text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 ${picked === c.id ? "border-brand-600 bg-brand-50" : "border-ink-200 hover:bg-ink-100"}`}
              >
                <span>
                  <span className="font-mono font-semibold">#{ref(c.id)}</span>
                  <span className="ml-2 text-ink-700">{c.table ? `Table ${c.table.code}` : "No table"}{c.tableId && c.tableId === order.tableId ? " · same table" : ""}</span>
                  <span className="block text-xs text-ink-600">{c.items.length} {c.items.length === 1 ? "item" : "items"} · {c.status.toLowerCase()}</span>
                </span>
                <span className="tabular-nums">{formatMoney(c.total)}</span>
              </button>
            ))}
          </div>
          <p className="text-xs text-ink-600">The other bill&apos;s items and kitchen tickets move to this bill; it closes as merged. A bill with a payment, coupon or discount cannot be merged in.</p>
          {error && <p role="alert" className="text-sm text-bad-700">{error}</p>}
        </div>
      )}
    </Dialog>
  );
}
