"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api, describeError } from "@/lib/api/client";
import type { OrderDTO } from "@/features/pos/types";
import { createSubmitGuard } from "@/features/pos/submitGuard";
import { KITCHEN_LABEL, kitchenState, previewSplit, reshapeBlocker } from "@/features/pos/splitPlan";
import { formatMoney, formatQty, toNumber } from "@/lib/format";
import { Dialog } from "@/components/ui/Dialog";
import { Button } from "@/components/ui/Button";
import { LoadingState, ErrorState } from "@/components/ui/States";

type SplitResult = { replayed: boolean; original: OrderDTO; order: OrderDTO };

/**
 * Take some lines (or part of a line: 2 of 3 dosas) off the running bill onto a new bill at the same table
 * (POST /api/orders/:id/split, orderOps.splitOrder). Lines keep their kitchen tickets; the order discount is shared by
 * value; a bill with a payment or a coupon on it is not reshaped. One Idempotency-Key per plan: a double click or a
 * retry after a lost answer returns the same new bill.
 */
export function SplitBillDialog({ orderId, tableCode, onClose, onSplit, onOpen }: { orderId: string; tableCode: string | null; onClose: () => void; onSplit: (r: SplitResult) => void; onOpen: (orderId: string) => void }) {
  const [order, setOrder] = useState<OrderDTO | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [moves, setMoves] = useState<Record<string, number>>({});
  const [covers, setCovers] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<SplitResult | null>(null);
  const guard = useRef(createSubmitGuard());

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      setOrder(await api<OrderDTO>(`/api/orders/${orderId}`));
    } catch (e) {
      setLoadError(e);
    }
  }, [orderId]);
  useEffect(() => void load(), [load]);

  if (loadError) return <Dialog open onClose={onClose} title="Split bill"><ErrorState error={loadError} onRetry={load} compact /></Dialog>;
  if (!order) return <Dialog open onClose={onClose} title="Split bill"><LoadingState label="Loading order…" /></Dialog>;

  const ref = (id: string) => id.slice(-6).toUpperCase();
  const blocker = reshapeBlocker(order);
  const preview = previewSplit(order, moves);
  const set = (id: string, n: number) => setMoves((m) => ({ ...m, [id]: n }));

  async function confirm() {
    if (!order || preview.error || blocker) return;
    const lines = order.items.flatMap((it) => {
      const n = moves[it.id] ?? 0;
      if (n <= 0) return [];
      return [n >= toNumber(it.qty) ? { orderItemId: it.id } : { orderItemId: it.id, qty: n }];
    });
    const body = { lines, covers };
    setBusy(true);
    setError(null);
    const r = await guard.current.run(JSON.stringify(body), (key) => api<SplitResult>(`/api/orders/${order.id}/split`, { method: "POST", idempotencyKey: key, body }));
    setBusy(false);
    if (r.status === "busy") return;
    if (r.status === "error") return setError(describeError(r.error));
    setDone(r.value);
    onSplit(r.value);
  }

  if (done) {
    return (
      <Dialog open onClose={onClose} title="Bill split" size="md" footer={<><Button size="lg" onClick={() => onOpen(done.order.id)}>Open new bill</Button><Button variant="primary" size="lg" onClick={onClose} data-autofocus>Stay on this bill</Button></>}>
        <div role="status" className="space-y-2 text-sm">
          <p>
            New bill <span className="font-mono font-semibold">#{ref(done.order.id)}</span> · {formatMoney(done.order.total)}
            {tableCode ? ` at table ${tableCode}` : ""}.
          </p>
          <p>
            This bill <span className="font-mono font-semibold">#{ref(done.original.id)}</span> now comes to {formatMoney(done.original.total)}.
          </p>
          <p className="text-ink-700">Each bill is paid and invoiced on its own. Both are under Open orders.</p>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog
      open
      onClose={busy ? () => undefined : onClose}
      title="Split bill"
      description={`Order #${ref(order.id)}${tableCode ? ` · table ${tableCode}` : ""} · total ${formatMoney(order.total)}`}
      size="lg"
      footer={
        <Button variant="primary" size="lg" onClick={() => void confirm()} disabled={Boolean(preview.error || blocker)} loading={busy}>
          Move to new bill
        </Button>
      }
    >
      <div className="space-y-4">
        {blocker && <p role="alert" className="rounded-md border border-bad-100 bg-bad-50 px-3 py-2 text-sm text-bad-700">{blocker}</p>}
        <table className="w-full text-sm" aria-label="Items to move">
          <thead>
            <tr className="text-left text-xs uppercase text-ink-600">
              <th className="py-1 font-semibold">Item</th>
              <th className="py-1 font-semibold">Kitchen</th>
              <th className="py-1 text-right font-semibold">On bill</th>
              <th className="py-1 text-right font-semibold">To new bill</th>
            </tr>
          </thead>
          <tbody>
            {order.items.map((it) => {
              const qty = toNumber(it.qty);
              const state = kitchenState(order, it.id);
              const voided = state === "VOIDED";
              const n = moves[it.id] ?? 0;
              const whole = Number.isInteger(qty);
              return (
                <tr key={it.id} className="border-t border-ink-100 align-middle">
                  <td className="py-2 pr-2">
                    {it.name}
                    {it.modifiers.length > 0 && <span className="block text-xs text-ink-600">{it.modifiers.map((m) => m.name).join(", ")}</span>}
                    <span className="block text-xs text-ink-600 tabular-nums">{formatMoney(it.lineTotal)}</span>
                  </td>
                  <td className={`py-2 text-xs ${voided ? "text-bad-700" : "text-ink-700"}`}>{KITCHEN_LABEL[state]}{voided ? " · remove with manager approval first" : ""}</td>
                  <td className="py-2 text-right tabular-nums">{formatQty(it.qty)}</td>
                  <td className="py-2">
                    <div className="flex items-center justify-end gap-1" role="group" aria-label={`Move ${it.name}`}>
                      {whole ? (
                        <>
                          <Button size="sm" aria-label={`One less ${it.name}`} onClick={() => set(it.id, Math.max(0, n - 1))} disabled={voided || n <= 0 || busy}>−</Button>
                          <output aria-label={`${it.name} to move`} className="w-8 text-center tabular-nums">{n}</output>
                          <Button size="sm" aria-label={`One more ${it.name}`} onClick={() => set(it.id, Math.min(qty, n + 1))} disabled={voided || n >= qty || busy}>+</Button>
                        </>
                      ) : (
                        <Button size="sm" onClick={() => set(it.id, n > 0 ? 0 : qty)} disabled={voided || busy} aria-pressed={n > 0}>{n > 0 ? "Moving" : "Move"}</Button>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>

        <div className="flex items-center justify-between gap-2 text-sm">
          <span id="split-covers">Guests on the new bill</span>
          <span className="flex items-center gap-1">
            <Button size="sm" aria-label="One guest fewer" onClick={() => setCovers((c) => Math.max(1, c - 1))} disabled={covers <= 1}>−</Button>
            <output aria-label="Guests on the new bill" className="w-8 text-center tabular-nums">{covers}</output>
            <Button size="sm" aria-label="One guest more" onClick={() => setCovers((c) => Math.min(Math.max(1, order.covers - 1), c + 1))} disabled={covers >= Math.max(1, order.covers - 1)}>+</Button>
          </span>
        </div>

        <div className="grid grid-cols-2 gap-3" aria-label="Bills after the split">
          {([["This bill", preview.kept], ["New bill", preview.moved]] as const).map(([label, t]) => (
            <dl key={label} className="space-y-1 rounded-md border border-ink-200 p-3 text-sm" aria-label={label}>
              <dt className="font-semibold">{label}</dt>
              <dd className="flex justify-between"><span>Subtotal</span><span className="tabular-nums">{formatMoney(t.subtotal)}</span></dd>
              {t.discount > 0 && <dd className="flex justify-between"><span>Discount</span><span className="tabular-nums">−{formatMoney(t.discount)}</span></dd>}
              <dd className="flex justify-between"><span>Tax</span><span className="tabular-nums">{formatMoney(t.tax)}</span></dd>
              <dd className="flex justify-between font-semibold"><span>Total</span><span className="tabular-nums" data-testid={`${label === "New bill" ? "new" : "kept"}-total`}>{formatMoney(t.total)}</span></dd>
            </dl>
          ))}
        </div>
        <p className="text-xs text-ink-600">Estimate. The kitchen keeps cooking from the same tickets; the bills show the server&apos;s figures after the split.</p>
        {(error || (preview.error && preview.movedLines > 0)) && <p role="alert" className="text-sm text-bad-700">{error ?? preview.error}</p>}
      </div>
    </Dialog>
  );
}
