"use client";

import { useState } from "react";
import { PrintBillNow } from "@/features/billing/PrintBillNow";
import type { CartAction, CartState } from "@/features/pos/cart";
import { POS_ORDER_TYPES } from "@/features/pos/cart";
import { estimateTotals } from "@/features/pos/estimate";
import { amountDue } from "@/features/pos/paymentMath";
import type { OrderDTO, TableDTO } from "@/features/pos/types";
import type { OutletChargeView } from "@/features/backoffice/outletCharges";
import { formatMoney, formatQty, toNumber } from "@/lib/format";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { Icon } from "@/components/ui/Icon";
import { Dialog } from "@/components/ui/Dialog";
import { Textarea } from "@/components/ui/Form";
import { ScrollRegion } from "@/components/ui/ScrollRegion";

type Props = {
  state: CartState;
  dispatch: (a: CartAction) => void;
  tables: TableDTO[];
  running: OrderDTO | null;
  onPickTable: () => void;
  onPickCustomer: () => void;
  canUseCustomers: boolean;
  /** Managers (order.cancel) may take a kitchen-voided item off the bill; everyone else only sees it flagged. */
  canRemoveVoided?: boolean;
  /** Keyboard shortcuts shown on the empty cart (the POS screen implements them). */
  shortcuts?: Array<{ key: string; label: string }>;
  onRemoveVoided?: (item: OrderDTO["items"][number]) => void;
  /** Staff who may change an order (order.modify) may remove an item the kitchen has not started; the server asks a manager when needed. */
  onRemoveSent?: (item: OrderDTO["items"][number]) => void;
  /** The outlet's charges (services/orderCharges.ts) and, for staff who may change an order, adding / taking one off. */
  charges?: OutletChargeView[];
  onSetCharge?: (kind: string, on: boolean) => void;
};

/** The order type a charge setting speaks of (services/orderCharges.ts chargeChannelOf). */
function chargeChannel(channel: string): string | null {
  if (channel === "DINE_IN" || channel === "QR") return "DINE_IN";
  if (channel === "TAKEAWAY") return "TAKEAWAY";
  if (channel === "DELIVERY" || channel === "ONLINE") return "DELIVERY";
  return null;
}
const PLATFORM_SOURCES = new Set(["PETPOOJA", "ZOMATO", "SWIGGY"]);
const chargeRate = (c: OutletChargeView) => (c.mode === "PERCENT" ? `${Number(c.value)}%` : formatMoney(c.value));

/** Lines sent to the kitchen whose every ticket is still New or Accepted: they can be removed before cooking starts (owner decision 2026-11-28). */
export function notStartedLineIds(order: OrderDTO | null): Set<string> {
  const states = new Map<string, boolean>();
  for (const k of order?.kots ?? []) {
    for (const it of k.items ?? []) {
      if (!it.orderItemId) continue;
      states.set(it.orderItemId, (states.get(it.orderItemId) ?? true) && (k.status === "NEW" || k.status === "ACCEPTED"));
    }
  }
  return new Set([...states].filter(([, v]) => v).map(([id]) => id));
}

/** Lines whose every kitchen ticket was voided (KOT CANCELLED): still on the bill until a manager removes them. */
function voidedLineIds(order: OrderDTO | null): Set<string> {
  const states = new Map<string, boolean>();
  for (const k of order?.kots ?? []) {
    for (const it of k.items ?? []) {
      if (!it.orderItemId) continue;
      states.set(it.orderItemId, (states.get(it.orderItemId) ?? true) && k.status === "CANCELLED");
    }
  }
  return new Set([...states].filter(([, v]) => v).map(([id]) => id));
}

function Row({ label, value, strong = false }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={`flex justify-between ${strong ? "rounded-md bg-vanilla-100 px-2 py-1.5 text-base font-semibold text-ink-900" : "text-sm text-ink-700"}`}>
      <span>{label}</span>
      <span className="tabular-nums">{value}</span>
    </div>
  );
}

export function CartPanel({ state, dispatch, tables, running, onPickTable, onPickCustomer, canUseCustomers, canRemoveVoided = false, onRemoveVoided, onRemoveSent, shortcuts = [], charges = [], onSetCharge }: Props) {
  const table = tables.find((t) => t.id === state.tableId);
  const voided = voidedLineIds(running);
  const notStarted = notStartedLineIds(running);
  const estimate = estimateTotals(state.lines);
  const locked = Boolean(running); // order type/table are fixed once the order exists
  // Some money already collected (shares or part payments) and some still due: said here, not only in the payment dialog.
  const due = running ? amountDue(toNumber(running.total), running.payments) : 0;
  // Charge lines are shown under the subtotal, never as dishes.
  const dishes = running ? running.items.filter((i) => i.kind !== "CHARGE") : [];
  const chargeLines = running ? running.items.filter((i) => i.kind === "CHARGE") : [];
  const dishSubtotal = running ? chargeLines.reduce((a, c) => a - toNumber(c.lineTotal), toNumber(running.subtotal)) : 0;
  const offered = running && !PLATFORM_SOURCES.has(running.source ?? "")
    ? charges.filter((c) => c.active && (c.channels as string[]).includes(chargeChannel(running.channel) ?? "") && !chargeLines.some((l) => l.chargeKind === c.kind))
    : [];
  const partDue = running && !["PAID", "CANCELLED", "REFUNDED"].includes(running.status) && due > 0 && due < toNumber(running.total) ? due : null;
  // In-app dialog (Electron does not implement window.prompt).
  const [noteFor, setNoteFor] = useState<{ key: string; name: string; text: string } | null>(null);
  const saveNote = () => {
    if (!noteFor) return;
    dispatch({ type: "setLineNote", key: noteFor.key, notes: noteFor.text });
    setNoteFor(null);
  };

  return (
    <section aria-label="Current order" className="flex min-h-0 flex-1 flex-col bg-paper">
      <div className="space-y-2 border-b border-ink-200 p-3">
        <div role="radiogroup" aria-label="Order type" className="grid grid-cols-3 gap-1 rounded-md bg-ink-100 p-1">
          {POS_ORDER_TYPES.map((t) => (
            <button
              key={t.value}
              type="button"
              role="radio"
              aria-checked={state.orderType === t.value}
              disabled={locked}
              onClick={() => dispatch({ type: "setOrderType", orderType: t.value })}
              className={`h-11 rounded text-sm font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 disabled:cursor-not-allowed ${state.orderType === t.value ? "bg-paper text-ink-900 shadow-xs" : "text-ink-500 hover:text-ink-800"}`}
            >
              {t.label}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap gap-2">
          {state.orderType === "DINE_IN" && (
            <Button size="sm" onClick={onPickTable} disabled={locked} aria-label={table ? `Table ${table.code}, change table` : "Choose table"}>
              <Icon name="table" /> {table ? `Table ${table.code}` : "Choose table"}
            </Button>
          )}
          {canUseCustomers && (
            <Button size="sm" onClick={onPickCustomer} disabled={locked}>
              <Icon name="user" /> {state.customer?.name ?? running?.customer?.name ?? "Customer"}
            </Button>
          )}
          {state.orderType === "DINE_IN" && (
            <label className="ml-auto flex items-center gap-1.5 text-sm text-ink-700">
              Covers
              <input id="pos-covers" name="covers" type="number" min={1} max={99} value={state.covers} disabled={locked} onChange={(e) => dispatch({ type: "setCovers", covers: Number(e.target.value) })} className="h-8 w-14 rounded border border-ink-300 px-2 text-sm" />
            </label>
          )}
        </div>
        {running && (
          <p className="flex items-center gap-2 text-xs text-ink-500">
            Running order <span className="font-mono">#{running.id.slice(-6).toUpperCase()}</span>
            {running.token && <span data-testid="running-token" className="rounded bg-brand-50 px-1.5 font-bold tabular-nums text-brand-800">Token {running.token}</span>}
            <Badge tone="info">{running.status}</Badge>
            {partDue !== null && <Badge tone="warn">Part-paid · {formatMoney(partDue)} due</Badge>}
            {running.source === "QR" && <Badge tone={running.status === "OPEN" ? "warn" : "neutral"}>{running.status === "OPEN" ? "QR · awaiting acceptance" : "QR"}</Badge>}
            {running.sync?.state === "QUEUED" && <Badge tone="warn">Waiting for cloud</Badge>}
            {running.sync?.state === "CONFLICT" && <Badge tone="bad">Cloud conflict</Badge>}
            <span className="ml-auto inline-flex items-center gap-2">
              {/* Silent print on the receipt printer (Owner 2026-11-22: no preview page, no Windows dialog). */}
              <PrintBillNow orderId={running.id} size="sm" />
              <a href={`/pos/bill/${running.id}`} className="font-medium text-brand-700 hover:underline">View</a>
            </span>
          </p>
        )}
        {running && running.kots && running.kots.length > 0 && (
          <ul aria-label="Kitchen tickets" className="flex flex-wrap gap-1.5">
            {running.kots.map((k) => (
              <li key={k.id}>
                <Badge tone={k.status === "READY" ? "ok" : k.status === "CANCELLED" ? "bad" : k.status === "SERVED" ? "neutral" : "warn"}>
                  KOT {k.number} · {k.status}
                </Badge>
              </li>
            ))}
          </ul>
        )}
      </div>

      <ScrollRegion axis="y" label="Current order items (scrolls)" className="min-h-0 flex-1">
        {running && dishes.length > 0 && (
          <div className="border-b border-ink-200 bg-ink-50 px-3 py-2">
            <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-ink-500">Already ordered</p>
            <ul className="space-y-1">
              {dishes.map((i) => (
                <li key={i.id} className="flex justify-between gap-2 text-sm text-ink-700">
                  <span>
                    {formatQty(i.qty)} × {i.name}
                    {i.modifiers.length > 0 && <span className="block text-xs text-ink-500">{i.modifiers.map((m) => m.name).join(", ")}</span>}
                    {onRemoveSent && notStarted.has(i.id) && !voided.has(i.id) && (
                      <span className="mt-0.5 flex">
                        <Button size="sm" variant="ghost" className="text-bad-600" onClick={() => onRemoveSent(i)} aria-label={`Remove ${i.name} before cooking`}>
                          Remove (kitchen has not started)
                        </Button>
                      </span>
                    )}
                    {voided.has(i.id) && (
                      <span className="mt-0.5 flex flex-wrap items-center gap-1.5">
                        <Badge tone="bad">Voided by kitchen · still on the bill</Badge>
                        {canRemoveVoided && onRemoveVoided ? (
                          <Button size="sm" variant="ghost" className="text-bad-600" onClick={() => onRemoveVoided(i)} aria-label={`Remove voided ${i.name} from the bill`}>
                            Remove from bill
                          </Button>
                        ) : (
                          <span className="text-xs text-ink-500">A manager removes it from the bill</span>
                        )}
                      </span>
                    )}
                  </span>
                  <span className="tabular-nums">{formatMoney(i.lineTotal)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {state.lines.length === 0 ? (
          <div className="flex flex-col items-center px-6 py-8 text-center" data-testid="cart-empty">
            <span aria-hidden className="mb-3 inline-flex h-14 w-14 items-center justify-center rounded-2xl bg-ink-100 text-ink-400">
              <svg viewBox="0 0 24 24" className="h-7 w-7" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round"><path d="M6 6h15l-1.5 9h-12z" /><path d="M6 6L5 3H2" /><circle cx="9" cy="20" r="1.4" /><circle cx="18" cy="20" r="1.4" /></svg>
            </span>
            <p className="text-sm font-semibold text-ink-700">{running ? "Add items to send another round." : "Tap menu items to start an order."}</p>
            {shortcuts.length > 0 && (
              <ul aria-label="Keyboard shortcuts" className="mt-4 w-full max-w-[15rem] space-y-1.5">
                {shortcuts.map((k) => (
                  <li key={k.key} className="flex items-center justify-between gap-3 text-sm text-ink-600">
                    <span>{k.label}</span>
                    <kbd className="min-w-9 rounded-md border border-ink-300 bg-paper px-1.5 py-0.5 text-center font-mono text-xs font-bold text-ink-900 shadow-[0_1px_0_rgba(28,22,18,0.12)]">{k.key}</kbd>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : (
          <>
          <div aria-hidden className="flex justify-between border-b border-ink-200 bg-ink-50 px-3 py-1.5 text-xs font-semibold uppercase tracking-eyebrow text-ink-600"><span>Item · Qty</span><span>Price</span></div>
          <ul aria-label="New items" className="divide-y divide-ink-100">
            {state.lines.map((l) => {
              const selected = state.selectedKey === l.key;
              return (
                <li key={l.key} className={`animate-slide-up px-3 py-2 ${selected ? "bg-brand-50" : ""}`} onClick={() => dispatch({ type: "select", key: l.key })}>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-ink-900">{l.name}</p>
                      {l.modifierLabels.length > 0 && <p className="text-xs text-ink-500">{l.modifierLabels.join(", ")}</p>}
                      {l.notes && <p className="text-xs italic text-warn-500">“{l.notes}”</p>}
                    </div>
                    <span className="shrink-0 text-sm font-semibold tabular-nums">{formatMoney(l.qty * (l.unitPrice + l.modifiersPerUnit))}</span>
                  </div>
                  <div className="mt-1.5 flex items-center gap-1.5">
                    <Button size="md" onClick={() => dispatch({ type: "dec", key: l.key })} aria-label={`Decrease ${l.name}`}><Icon name="minus" /></Button>
                    <input
                      aria-label={`Quantity of ${l.name}`}
                      inputMode="numeric"
                      value={l.qty}
                      onChange={(e) => dispatch({ type: "setQty", key: l.key, qty: Number(e.target.value) })}
                      className="h-10 w-12 rounded border border-ink-300 text-center text-base tabular-nums"
                    />
                    <Button size="md" onClick={() => dispatch({ type: "inc", key: l.key })} aria-label={`Increase ${l.name}`}><Icon name="plus" /></Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={`Note for ${l.name}`}
                      onClick={() => setNoteFor({ key: l.key, name: l.name, text: l.notes ?? "" })}
                    >
                      <Icon name="note" />
                    </Button>
                    <Button size="sm" variant="ghost" className="ml-auto text-bad-500" onClick={() => dispatch({ type: "remove", key: l.key })} aria-label={`Remove ${l.name}`}>
                      <Icon name="trash" />
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
          </>
        )}
      </ScrollRegion>

      <div className="space-y-1 border-t border-ink-200 p-3">
        {running ? (
          <>
            <Row label="Subtotal" value={formatMoney(dishSubtotal)} />
            {toNumber(running.discount) > 0 && <Row label="Discount" value={`− ${formatMoney(running.discount)}`} />}
            {chargeLines.map((c) => (
              <div key={c.id} className="flex items-center justify-between gap-2 text-sm text-ink-700">
                <span className="flex items-center gap-1">
                  {c.name}
                  {onSetCharge && (
                    <Button size="sm" variant="ghost" className="h-7 px-1.5 text-xs text-bad-600" onClick={() => onSetCharge(c.chargeKind ?? "", false)} aria-label={`Take ${c.name} off this bill`}>
                      Remove
                    </Button>
                  )}
                </span>
                <span className="tabular-nums">{formatMoney(c.lineTotal)}</span>
              </div>
            ))}
            {onSetCharge && offered.length > 0 && dishes.length > 0 && (
              <div className="flex flex-wrap gap-1.5 py-1">
                {offered.map((c) => (
                  <Button key={c.kind} size="sm" variant="secondary" onClick={() => onSetCharge(c.kind, true)}
                    title={c.kind === "SERVICE" ? "Only when the guest agrees to pay it" : undefined}>
                    + {c.label} ({chargeRate(c)}){c.kind === "SERVICE" ? " · guest agreed" : ""}
                  </Button>
                ))}
              </div>
            )}
            <Row label="Tax" value={formatMoney(running.tax)} />
            <Row label="Total" value={formatMoney(running.total)} strong />
            {state.lines.length > 0 && <p className="pt-1 text-xs text-ink-500">+ new items ≈ {formatMoney(estimate.total)} (priced by the server when sent)</p>}
          </>
        ) : (
          <>
            <Row label="Subtotal" value={formatMoney(estimate.subtotal)} />
            <Row label="Tax" value={formatMoney(estimate.tax)} />
            <Row label="Estimate" value={formatMoney(estimate.total)} strong />
            <p className="text-xs text-ink-500">Final prices are confirmed by the server when the order is placed.</p>
          </>
        )}
      </div>

      <Dialog
        open={noteFor !== null}
        onClose={() => setNoteFor(null)}
        title="Kitchen note"
        description={noteFor ? `Printed on the KOT under ${noteFor.name}.` : undefined}
        size="sm"
        footer={
          <>
            <Button onClick={() => setNoteFor(null)}>Cancel</Button>
            <Button variant="primary" onClick={saveNote}>Save note</Button>
          </>
        }
      >
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium text-ink-700">Note for this item</span>
          <Textarea
            data-autofocus
            value={noteFor?.text ?? ""}
            maxLength={200}
            placeholder="e.g. less spicy, no onion"
            onChange={(e) => setNoteFor((n) => (n ? { ...n, text: e.target.value } : n))}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                saveNote();
              }
            }}
          />
        </label>
      </Dialog>
    </section>
  );
}
