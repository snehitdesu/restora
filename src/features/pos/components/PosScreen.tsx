"use client";

import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { api, ApiError, describeError } from "@/lib/api/client";
import { useChimeOnIncrease } from "@/lib/sound";
import { POS_DEFAULT_ORDER_TYPE, cartBlocker, cartContextFromOrder, cartFingerprint, cartReducer, emptyCart, toOrderItems, type CartLine, type CartState } from "@/features/pos/cart";
import { needsConfiguration } from "@/features/pos/modifiers";
import { createSubmitGuard } from "@/features/pos/submitGuard";
import type { MenuItemDTO, OrderDTO, TableDTO } from "@/features/pos/types";
import { toNumber } from "@/lib/format";
import { MenuPanel } from "@/features/pos/components/MenuPanel";
import { CartPanel } from "@/features/pos/components/CartPanel";
import { ModifierDialog } from "@/features/pos/components/ModifierDialog";
import { TablePicker } from "@/features/pos/components/TablePicker";
import { CustomerPicker } from "@/features/pos/components/CustomerPicker";
import { PaymentDialog, type PaymentMode } from "@/features/pos/components/PaymentDialog";
import { COUNTER_METHODS, type CounterMethod } from "@/features/pos/paymentMath";
import { SplitBillDialog } from "@/features/pos/components/SplitBillDialog";
import { MergeBillsDialog } from "@/features/pos/components/MergeBillsDialog";
import { DiscountDialog } from "@/features/pos/components/DiscountDialog";
import { BuyerDialog } from "@/features/pos/components/BuyerDialog";
import { VoidedItemDialog } from "@/features/pos/components/VoidedItemDialog";
import { SentItemDialog } from "@/features/pos/components/SentItemDialog";
import { UpsellStrip } from "@/features/pos/components/UpsellStrip";
import { OpenOrdersDialog, isIncomingQr, isHeld, isPaidLateQr, type OpenOrder } from "@/features/pos/components/OpenOrdersDialog";
import { createPoller } from "@/lib/polling";
import { BACKGROUND_HEADER } from "@/constants/auth";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { LoadingState, ErrorState } from "@/components/ui/States";
import { useToast } from "@/components/ui/Toast";
import { withToken } from "@/domain/token";
import { CounterAutoLock } from "@/features/pos/components/CounterAutoLock";
import type { OutletChargeView } from "@/features/backoffice/outletCharges";

/** `coupons`: the edition serves Growth (lib/edition.ts); RESTORA Desktop offers the manual discount only. */
/** `modify`: split / merge running bills (order.modify). */
export type PosPermissions = { pay: boolean; discount: boolean; cancel: boolean; customerView: boolean; customerManage: boolean; coupons: boolean; modify?: boolean };

type Action = "save" | "send" | "pay" | "cancel" | null;

/** Counter POS. Every mutation goes through /api; the cart is only a draft until the server confirms. */
export function PosScreen({ outletId, perms }: { outletId: string; perms: PosPermissions }) {
  const toast = useToast();
  const [menu, setMenu] = useState<MenuItemDTO[] | null>(null);
  const [tables, setTables] = useState<TableDTO[]>([]);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [cart, dispatch] = useReducer(cartReducer, emptyCart(POS_DEFAULT_ORDER_TYPE));
  const [running, setRunning] = useState<OrderDTO | null>(null);
  const [configuring, setConfiguring] = useState<MenuItemDTO | null>(null);
  const [dialog, setDialog] = useState<"table" | "customer" | "orders" | "cancel" | "discount" | "buyer" | "split" | "merge" | "keys" | null>(null);
  // The order being built (not yet sent) is kept for this browser tab, so a sign-out, an expired session or a reload
  // brings it back instead of losing it (UX fix list 2026-11-25). Only new lines, never a running order; cleared when
  // the cart is empty. sessionStorage: nothing outlives the tab.
  const draftKey = `restora.pos.draft.${outletId}`;
  const draftRestored = useRef(false);
  useEffect(() => {
    if (draftRestored.current) return;
    draftRestored.current = true;
    try {
      const saved = JSON.parse(sessionStorage.getItem(draftKey) ?? "null") as { lines?: CartLine[] } | null;
      if (saved?.lines?.length) {
        for (const l of saved.lines) { const { key: _key, ...line } = l; dispatch({ type: "add", line }); }
        toast.show("Brought back the order you had not sent yet", "ok");
      }
    } catch {
      /* nothing to bring back */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the POS opens
  }, []);
  useEffect(() => {
    if (!draftRestored.current) return;
    try {
      if (cart.lines.length && !running) sessionStorage.setItem(draftKey, JSON.stringify({ lines: cart.lines }));
      else sessionStorage.removeItem(draftKey);
    } catch {
      /* private window: no draft kept */
    }
  }, [cart.lines, running, draftKey]);
  /** Digits typed outside any field: the quantity of the next dish tapped ("3" then Masala Dosa = 3 dosas). */
  const [pendingQty, setPendingQty] = useState("");
  const [voidedItem, setVoidedItem] = useState<OrderDTO["items"][number] | null>(null);
  const [sentItem, setSentItem] = useState<OrderDTO["items"][number] | null>(null);
  const [payingOrderId, setPayingOrderId] = useState<string | null>(null);
  const [payMode, setPayMode] = useState<PaymentMode>("amount");
  // The "Pay by" row (UI phase 3): one tap opens payment with that method chosen.
  const [payMethod, setPayMethod] = useState<CounterMethod>("CASH");
  // The cart as it was before Clear, offered back for 5 seconds.
  const [undoCart, setUndoCart] = useState<CartState | null>(null);
  useEffect(() => {
    if (!undoCart) return;
    const t = setTimeout(() => setUndoCart(null), 5000);
    return () => clearTimeout(t);
  }, [undoCart]);
  const [busy, setBusy] = useState<Action>(null);
  const [reason, setReason] = useState("");
  const guard = useRef(createSubmitGuard());
  const searchRef = useRef<HTMLInputElement>(null);
  const [incoming, setIncoming] = useState(0);
  // A new guest QR order chimes at the counter (UX fix list 2026-11-25).
  useChimeOnIncrease(incoming, "newOrder");
  const [held, setHeld] = useState(0);
  const [holdName, setHoldName] = useState("");

  // Guests' QR orders arrive without anyone at the till: poll for ones still waiting for their online payment.
  useEffect(() => {
    const p = createPoller<{ items: OpenOrder[] }>({
      intervalMs: 10_000,
      fetch: (signal) => api<{ items: OpenOrder[] }>("/api/orders", { query: { outletId, active: "true", take: 100 }, signal, headers: { [BACKGROUND_HEADER]: "1" } }),
      onData: (d) => { setIncoming(d.items.filter(isIncomingQr).length); setHeld(d.items.filter(isHeld).length); },
    });
    p.start();
    return () => p.stop();
  }, [outletId]);

  const loadTables = useCallback(async () => {
    try {
      setTables(await api<TableDTO[]>("/api/master/tables", { query: { outletId } }));
    } catch (e) {
      if (!(e instanceof ApiError && e.kind === "forbidden")) toast.show(`Tables: ${describeError(e)}`, "bad");
    }
  }, [outletId, toast]);

  const load = useCallback(async () => {
    setLoadError(null);
    setMenu(null);
    try {
      const [items] = await Promise.all([api<MenuItemDTO[]>("/api/menu", { query: { outletId, activeOnly: "true" } }), loadTables()]);
      setMenu(items);
    } catch (e) {
      setLoadError(e);
    }
  }, [outletId, loadTables]);

  useEffect(() => {
    void load();
  }, [load]);

  const refreshRunning = useCallback(async (orderId: string) => {
    const o = await api<OrderDTO>(`/api/orders/${orderId}`);
    setRunning(["PAID", "CANCELLED", "REFUNDED"].includes(o.status) ? null : o);
    return o;
  }, []);

  // UX plan 3.4: the outlet's most-sold dishes for the menu's "Popular" tab (none when offline or not allowed).
  const [popular, setPopular] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    api<{ menuItemIds: string[] }>("/api/menu/popular", { query: { outletId }, headers: { [BACKGROUND_HEADER]: "1" } }).then((r) => { if (live) setPopular(Array.isArray(r?.menuItemIds) ? r.menuItemIds : []); }).catch(() => { if (live) setPopular([]); });
    return () => { live = false; };
  }, [outletId]);

  // The outlet's service / packaging / delivery charges (services/orderCharges.ts): offered on the running bill.
  const [outletCharges, setOutletCharges] = useState<OutletChargeView[]>([]);
  useEffect(() => {
    let live = true;
    api<OutletChargeView[]>(`/api/master/outlets/${outletId}/charges`).then((r) => { if (live) setOutletCharges(r.filter((c) => c.active)); }).catch(() => { if (live) setOutletCharges([]); });
    return () => { live = false; };
  }, [outletId]);
  const setCharge = useCallback(async (kind: string, on: boolean) => {
    if (!running) return;
    try {
      await api(`/api/orders/${running.id}/charges`, { method: "POST", body: { kind, on } });
      await refreshRunning(running.id);
    } catch (e) {
      toast.show(describeError(e), "bad");
    }
  }, [running, refreshRunning, toast]);

  // Keyboard: "/" or F1 focuses search; Ctrl/Cmd+Enter or F2 sends to the kitchen; F4 sends and pays.
  // F2 / F4 obey exactly the rules of their buttons (shortcutRef is refreshed every render): no permission, nothing
  // to send or an action already running → the key does nothing. Nothing fires while a dialog is open.
  const sendRef = useRef<() => void>(() => undefined);
  const shortcutRef = useRef<{ send: (() => void) | null; pay: (() => void) | null }>({ send: null, pay: null });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement)?.closest("input, textarea, select, [role=dialog]");
      if (e.key === "/" && !typing) {
        e.preventDefault();
        searchRef.current?.focus();
      } else if (e.key === "?" && !typing) {
        e.preventDefault();
        setDialog("keys");
      } else if (/^[0-9]$/.test(e.key) && !typing && !e.ctrlKey && !e.metaKey && !e.altKey) {
        setPendingQty((p) => (p + e.key).replace(/^0+/, "").slice(-2));
      } else if (e.key === "Escape" && !typing) {
        setPendingQty("");
      } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        sendRef.current();
      } else if (e.key === "F1" || e.key === "F2" || e.key === "F4") {
        e.preventDefault(); // F1 would otherwise open the browser's help page
        if (document.querySelector('[role="dialog"]')) return;
        if (e.key === "F1") searchRef.current?.focus();
        else (e.key === "F2" ? shortcutRef.current.send : shortcutRef.current.pay)?.();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  function addLine(line: Omit<CartLine, "key">) {
    const typed = Number(pendingQty);
    dispatch({ type: "add", line: typed > 0 && line.qty === 1 ? { ...line, qty: Math.min(99, typed) } : line });
    setPendingQty("");
    setConfiguring(null);
  }

  function pick(item: MenuItemDTO) {
    if (needsConfiguration(item)) return setConfiguring(item);
    addLine({ menuItemId: item.id, name: item.name, modifierOptionIds: [], modifierLabels: [], unitPrice: item.effectivePrice, modifiersPerUnit: 0, taxPct: toNumber(item.taxPct), qty: 1 });
  }

  async function chooseTable(t: TableDTO) {
    setDialog(null);
    dispatch({ type: "setTable", tableId: t.id });
    if (t.status === "AVAILABLE" || t.status === "RESERVED") return setRunning(null);
    try {
      const { items } = await api<{ items: Array<{ id: string }> }>("/api/orders", { query: { outletId, tableId: t.id, active: "true", take: 1 } });
      if (items[0]) await refreshRunning(items[0].id);
      else setRunning(null);
    } catch (e) {
      toast.show(describeError(e), "bad");
    }
  }

  function restoreCartContext(o: OrderDTO) {
    const ctx = cartContextFromOrder({
      channel: o.channel,
      tableId: o.tableId,
      covers: o.covers,
      customer: o.customer ? { id: o.customer.id, name: o.customer.name, phone: o.customer.phone } : null,
    });
    dispatch({ type: "restoreContext", ...ctx });
  }

  async function openOrder(orderId: string) {
    setDialog(null);
    try {
      const o = await refreshRunning(orderId);
      restoreCartContext(o);
    } catch (e) {
      toast.show(describeError(e), "bad");
    }
  }

  function failure(e: unknown) {
    if (e instanceof ApiError && e.kind === "unauthorized") window.location.href = `/login?next=/pos`;
    toast.show(describeError(e), "bad");
  }

  /** New order: one atomic, idempotent POST (order + lines [+ kitchen]). */
  async function placeNew(submit: boolean, thenPay: boolean, action: Action) {
    const blocker = cartBlocker(cart);
    if (blocker) return toast.show(blocker, "bad");
    setBusy(action);
    const result = await guard.current.run(cartFingerprint(cart, submit ? "send" : "save"), (key) =>
      api<OrderDTO>("/api/orders", {
        method: "POST",
        idempotencyKey: key,
        body: { outletId, channel: cart.orderType, tableId: cart.tableId ?? undefined, customerId: cart.customer?.id, covers: cart.covers, notes: cart.notes || undefined, items: toOrderItems(cart), submit, ...(submit ? {} : { hold: true, holdLabel: holdName.trim() || undefined }) },
      })
    );
    setBusy(null);
    if (result.status === "busy") return;
    if (result.status === "error") return failure(result.error);
    const order = result.value;
    restoreCartContext(order);
    void loadTables();
    if (!submit) setHoldName("");
    toast.show(submit ? `${withToken(`Order #${order.id.slice(-6).toUpperCase()}`, order.token)} sent to kitchen` : `Order #${order.id.slice(-6).toUpperCase()} saved${holdName.trim() ? ` as “${holdName.trim()}”` : ""}`, "ok");
    if (thenPay) setPayingOrderId(order.id);
    try {
      restoreCartContext(await refreshRunning(order.id));
    } catch {
      restoreCartContext(order);
      if (!["PAID", "CANCELLED", "REFUNDED"].includes(order.status)) setRunning(order);
    }
  }

  /** Running order: add the new round, then fire it (or submit if the order was only saved). */
  async function addToRunning(thenPay: boolean, action: Action) {
    if (!running) return;
    // A guest's QR order reaches the kitchen only once its online payment is verified; the server refuses
    // sending it, adding to it with a kitchen ticket, or settling it at the counter (no override).
    if (isIncomingQr(running)) {
      toast.show(`Order #${running.id.slice(-6).toUpperCase()} is waiting for the guest's online payment. It goes to the kitchen automatically once the payment is verified.`, "bad");
      return;
    }
    // Paid online but confirmed late: Send releases it to the kitchen and settles the bill (the server checks it is paid).
    // Adding dishes is refused: the guest paid for exactly this order.
    if (isPaidLateQr(running) && cart.lines.length > 0) {
      toast.show(`Order #${running.id.slice(-6).toUpperCase()} was paid online for exactly these dishes. Send it as it is, or refund it.`, "bad");
      return;
    }
    if (cart.lines.length === 0) {
      // Nothing new to add. An order still OPEN (saved here) goes to the kitchen
      // first: once PAID it can no longer be fired, and the food would never be made.
      if (running.status === "OPEN") {
        setBusy(action);
        const result = await guard.current.run(`accept:${running.id}`, () => api(`/api/orders/${running.id}/submit`, { method: "POST", body: {} }));
        setBusy(null);
        await refreshRunning(running.id).catch(() => undefined);
        if (result.status === "busy") return;
        if (result.status === "error") return failure(result.error);
        toast.show(`Order #${running.id.slice(-6).toUpperCase()} accepted and sent to kitchen`, "ok");
        void loadTables();
      }
      if (thenPay) setPayingOrderId(running.id);
      return;
    }
    setBusy(action);
    // One atomic, keyed round (lines + kitchen ticket): a retry after a lost response
    // replays the original round instead of adding the lines a second time.
    const result = await guard.current.run(cartFingerprint(cart, `round:${running.id}`), (key) =>
      api(`/api/orders/${running.id}/rounds`, { method: "POST", idempotencyKey: key, body: { items: toOrderItems(cart), fire: true } })
    );
    if (result.status === "ok") for (const l of cart.lines) dispatch({ type: "remove", key: l.key }); // the round was confirmed
    setBusy(null);
    await refreshRunning(running.id).catch(() => undefined);
    if (result.status === "busy") return;
    if (result.status === "error") return failure(result.error);
    toast.show("Sent to kitchen", "ok");
    if (thenPay) setPayingOrderId(running.id);
  }

  const send = () => (running ? addToRunning(false, "send") : placeNew(true, false, "send"));
  sendRef.current = () => void (busy ? undefined : send());
  const pay = () => (running ? addToRunning(true, "pay") : placeNew(true, true, "pay"));

  async function cancelRunning() {
    if (!running || reason.trim().length < 3) return;
    setBusy("cancel");
    try {
      await api(`/api/orders/${running.id}/cancel`, { method: "POST", body: { reason: reason.trim() } });
      toast.show("Order cancelled", "ok");
      setRunning(null);
      setDialog(null);
      setReason("");
      dispatch({ type: "clear", orderType: POS_DEFAULT_ORDER_TYPE });
      void loadTables();
    } catch (e) {
      failure(e);
    } finally {
      setBusy(null);
    }
  }

  if (loadError) return <ErrorState error={loadError} onRetry={load} />;
  if (!menu) return <LoadingState label="Loading menu…" />;

  const tableCode = (id: string | null) => tables.find((t) => t.id === id)?.code ?? null;
  const hasLines = cart.lines.length > 0;
  shortcutRef.current = {
    send: (hasLines || running?.status === "OPEN") && busy === null ? () => void send() : null,
    pay: perms.pay && (hasLines || running) && busy === null ? () => { setPayMode("amount"); void pay(); } : null,
  };
  const waiting = [incoming ? `${incoming} new QR ${incoming === 1 ? "order" : "orders"}` : "", held ? `${held} held` : ""].filter(Boolean);
  const openOrdersLabel = waiting.length ? `Open orders, ${waiting.join(", ")}` : "Open orders";

  return (
    <div className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-[1fr_22rem] lg:grid-cols-[1fr_26rem]">
      {/* Enrolled counters lock after the Owner's auto-lock time, never mid-bill: unsent lines live only here. */}
      <CounterAutoLock busy={cart.lines.length > 0 || payingOrderId !== null || dialog !== null || configuring !== null || busy !== null} />
      <MenuPanel ref={searchRef} items={menu} onPick={pick} popular={popular} />

      <div className="flex min-h-0 flex-col border-l border-ink-200">
        <CartPanel
          state={cart}
          dispatch={dispatch}
          tables={tables}
          running={running}
          onPickTable={() => setDialog("table")}
          onPickCustomer={() => setDialog("customer")}
          canUseCustomers={perms.customerView}
          canRemoveVoided={perms.cancel}
          onRemoveVoided={setVoidedItem}
          onRemoveSent={perms.modify ? setSentItem : undefined}
          charges={outletCharges}
          onSetCharge={perms.modify ? (kind, on) => void setCharge(kind, on) : undefined}
          shortcuts={[{ key: "F1 or /", label: "Search menu" }, { key: "F2 or Ctrl+Enter", label: "Send to kitchen" }, ...(perms.pay ? [{ key: "F4", label: "Send & pay" }] : []), { key: "?", label: "All shortcuts" }]}
        />
        <UpsellStrip
          outletId={outletId}
          menuItemIds={[...cart.lines.map((l) => l.menuItemId), ...(running?.items ?? []).flatMap((i) => (i.menuItemId ? [i.menuItemId] : []))]}
          disabled={Boolean(running && ["PAID", "CANCELLED", "REFUNDED"].includes(running.status))}
          onAdd={(h) => { const item = menu.find((m) => m.id === h.menuItemId); if (item) pick(item); }}
        />
        {!running && hasLines && (
          <div className="border-t border-ink-200 bg-ink-50 px-2 pt-2">
            <label htmlFor="hold-name" className="sr-only">Bill name (optional)</label>
            <input id="hold-name" name="holdName" value={holdName} onChange={(e) => setHoldName(e.target.value)} maxLength={60} autoComplete="off"
              placeholder="Name this bill if you save it (optional)" className="h-9 w-full rounded-md border border-ink-300 bg-paper px-3 text-sm" />
          </div>
        )}
        {running && (perms.modify || perms.pay) && (
          <div className="grid grid-cols-3 gap-2 border-t border-ink-200 bg-ink-50 px-2 pt-2" role="toolbar" aria-label="Bill actions">
            {perms.modify && running && <Button onClick={() => setDialog("buyer")} disabled={busy !== null} title="Put a company's GSTIN and name on the invoice">GST bill</Button>}
            {perms.modify && <Button onClick={() => setDialog("split")} disabled={busy !== null}>Split bill</Button>}
            {perms.modify && <Button onClick={() => setDialog("merge")} disabled={busy !== null}>Merge bills</Button>}
            {perms.pay && <Button onClick={() => { setPayMode("shares"); void pay(); }} disabled={busy !== null} title="Share the bill equally; each person pays their share">Equal shares</Button>}
          </div>
        )}
        {perms.pay && (
          <div className="flex items-center gap-1.5 border-t border-ink-200 bg-paper px-2 py-1.5" role="group" aria-label="Pay by">
            <span className="px-1 text-xs font-semibold uppercase tracking-eyebrow text-ink-500">Pay by</span>
            {COUNTER_METHODS.filter((m) => m.value === "CASH" || m.value === "CARD" || m.value === "UPI").map((m) => (
              <Button key={m.value} size="lg" className="flex-1" disabled={(!hasLines && !running) || busy !== null}
                onClick={() => { setPayMethod(m.value); setPayMode("amount"); void pay(); }}>
                {m.label}
              </Button>
            ))}
          </div>
        )}
        {undoCart && (
          <div role="status" className="flex items-center justify-between gap-2 border-t border-ink-200 bg-vanilla-100 px-3 py-2 text-sm text-ink-900">
            <span>Cart cleared ({undoCart.lines.length} {undoCart.lines.length === 1 ? "item" : "items"})</span>
            <Button size="md" onClick={() => { dispatch({ type: "restore", state: undoCart }); setUndoCart(null); }}>Undo</Button>
          </div>
        )}
        <div className="grid grid-cols-3 gap-2 border-t border-ink-200 bg-ink-50 p-2" role="toolbar" aria-label="Order actions">
          <Button size="lg" onClick={() => setDialog("orders")} aria-label={openOrdersLabel}>
            Open orders
            {incoming > 0 && <span aria-hidden className="ml-1.5 inline-block min-w-[1.5rem] rounded-full bg-warn-500 px-2 text-center text-xs font-bold text-white tabular-nums">{incoming}</span>}
            {held > 0 && <span aria-hidden className="ml-1.5 rounded-full bg-ink-200 px-2 text-xs font-semibold text-ink-700 tabular-nums">{held} held</span>}
          </Button>
          <Button size="lg" onClick={() => {
            // Clear keeps the cart for 5 seconds so a mis-tap can be undone (UI pass 1); a running order just closes.
            if (!running && hasLines) setUndoCart(cart);
            if (running) setRunning(null);
            dispatch({ type: "clear", orderType: POS_DEFAULT_ORDER_TYPE });
          }} disabled={!hasLines && !running}>
            {running ? "Close" : "Clear"}
          </Button>
          {running ? (
            perms.cancel ? <Button size="lg" variant="danger" onClick={() => setDialog("cancel")}>Cancel order</Button> : <span />
          ) : (
            <Button size="lg" onClick={() => placeNew(false, false, "save")} loading={busy === "save"} disabled={!hasLines || busy !== null} title="Save the order without sending it to the kitchen">
              Save
            </Button>
          )}
          {running && perms.discount && (
            <Button size="xl" onClick={() => setDialog("discount")}>Discount</Button>
          )}
          {/* Takeaway is usually paid at once: "Send & pay" is then the one primary action and this one steps back. */}
          <Button size="xl" variant={!running && cart.orderType === "TAKEAWAY" && perms.pay ? "secondary" : "primary"} className={`${running && perms.discount ? "col-span-2" : "col-span-3"} text-lg font-bold`} onClick={() => void send()} loading={busy === "send"} disabled={(!hasLines && running?.status !== "OPEN") || busy !== null}>
            Send to kitchen
            <kbd aria-hidden className="rounded border border-current px-1.5 text-xs font-semibold opacity-80">F2</kbd>
          </Button>
          {perms.pay && (
            // Owner spec: rich emerald #16A34A. White on it is 3.3:1, so the label is LARGE BOLD (≥ 18.66 px bold: WCAG large text, 3:1).
            <Button size="xl" variant="success" className="col-span-3 !bg-pay text-[1.2rem] font-extrabold hover:!bg-pay-hover active:!bg-pay-hover disabled:!bg-pay/40" onClick={() => { setPayMode("amount"); void pay(); }} loading={busy === "pay"} disabled={(!hasLines && !running) || busy !== null}>
              {running ? "Pay" : "Send & pay"}
              <kbd aria-hidden className="rounded border border-white/40 px-1.5 text-xs font-semibold">F4</kbd>
            </Button>
          )}
        </div>
      </div>

      {configuring && <ModifierDialog item={configuring} onClose={() => setConfiguring(null)} onAdd={addLine} />}
      {pendingQty && (
        <div role="status" className="fixed bottom-4 left-4 z-40 rounded-lg bg-espresso px-3 py-2 text-sm font-semibold text-white shadow-pop">
          ×{pendingQty}: tap a dish to add {pendingQty} · Esc cancels
        </div>
      )}
      {dialog === "keys" && (
        <Dialog open onClose={() => setDialog(null)} title="Keyboard shortcuts" size="sm">
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
            {[
              ["F1 or /", "Search the menu"],
              ["3 then a dish", "Add 3 of that dish (any number up to 99)"],
              ["F2 or Ctrl+Enter", "Send to kitchen"],
              ...(perms.pay ? [["F4", "Send & pay (Pay on a running order)"]] : []),
              ["Esc", "Cancel a typed quantity, close a window"],
              ["?", "This list"],
            ].map(([k, v]) => (
              <div key={k} className="contents">
                <dt><kbd className="rounded border border-ink-300 bg-ink-50 px-1.5 py-0.5 font-mono text-xs">{k}</kbd></dt>
                <dd className="text-ink-700">{v}</dd>
              </div>
            ))}
          </dl>
        </Dialog>
      )}
      {dialog === "table" && <TablePicker tables={tables} selectedId={cart.tableId} onSelect={chooseTable} onClose={() => setDialog(null)} />}
      {dialog === "customer" && (
        <CustomerPicker current={cart.customer} canCreate={perms.customerManage} onSelect={(c) => { dispatch({ type: "setCustomer", customer: c }); setDialog(null); }} onClose={() => setDialog(null)} />
      )}
      {dialog === "orders" && <OpenOrdersDialog outletId={outletId} tableCode={tableCode} tables={tables} onOpen={openOrder} onClose={() => setDialog(null)} />}
      {dialog === "cancel" && (
        <Dialog
          open
          onClose={() => setDialog(null)}
          title="Cancel order"
          description="This voids the order. It cannot be undone."
          size="sm"
          footer={<Button variant="danger" onClick={cancelRunning} loading={busy === "cancel"} disabled={reason.trim().length < 3}>Cancel order</Button>}
        >
          <label className="block text-sm">
            Reason (required)
            <input id="cancel-reason" name="reason" value={reason} onChange={(e) => setReason(e.target.value)} data-autofocus className="mt-1 h-10 w-full rounded-md border border-ink-300 px-3 text-sm" />
          </label>
        </Dialog>
      )}
      {sentItem && running && <SentItemDialog item={sentItem} onClose={() => setSentItem(null)} onChanged={() => refreshRunning(running.id)} />}
      {voidedItem && running && <VoidedItemDialog item={voidedItem} onClose={() => setVoidedItem(null)} onChanged={() => refreshRunning(running.id)} />}
      {dialog === "split" && running && (
        <SplitBillDialog
          orderId={running.id}
          tableCode={tableCode(running.tableId)}
          onClose={() => setDialog(null)}
          onSplit={() => { void refreshRunning(running.id).catch(() => undefined); void loadTables(); }}
          onOpen={(id) => void openOrder(id)}
        />
      )}
      {dialog === "merge" && running && (
        <MergeBillsDialog
          order={running}
          outletId={outletId}
          onClose={() => setDialog(null)}
          onMerged={(o) => { setDialog(null); setRunning(o); void loadTables(); toast.show(`Bills merged into order #${o.id.slice(-6).toUpperCase()}`, "ok"); }}
        />
      )}
      {dialog === "buyer" && running && <BuyerDialog order={running} onClose={() => setDialog(null)} onChanged={() => refreshRunning(running.id)} />}
      {dialog === "discount" && running && <DiscountDialog order={running} coupons={perms.coupons} onClose={() => setDialog(null)} onChanged={() => refreshRunning(running.id)} />}
      {payingOrderId && (
        <PaymentDialog
          orderId={payingOrderId}
          initialMode={payMode}
          initialMethod={payMethod}
          onClose={() => { setPayingOrderId(null); setPayMode("amount"); if (running) void refreshRunning(running.id).catch(() => undefined); }}
          onSettled={() => {
            setRunning(null);
            dispatch({ type: "clear", orderType: POS_DEFAULT_ORDER_TYPE });
            void loadTables();
            toast.show("Payment complete", "ok");
          }}
        />
      )}
    </div>
  );
}
