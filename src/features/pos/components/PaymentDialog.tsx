"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api, describeError } from "@/lib/api/client";
import { newIdempotencyKey } from "@/lib/idempotency";
import type { OrderDTO, PaymentDTO } from "@/features/pos/types";
import { COUNTER_METHODS, METHOD_KEYS, amountDue, planPayment, type CounterMethod } from "@/features/pos/paymentMath";
import { paidShares, shareLabel, unconfirmedCounterPayments } from "@/features/pos/splitPlan";
import { formatMoney, humanize, toNumber } from "@/lib/format";
import { Dialog } from "@/components/ui/Dialog";
import { Button } from "@/components/ui/Button";
import { LoadingState, ErrorState } from "@/components/ui/States";
import { withToken } from "@/domain/token";
import { BillPrintStatus } from "@/features/pos/components/BillPrintStatus";

class PaymentDeclined extends Error {
  constructor() {
    super("The payment was declined. Try again or use another method.");
  }
}

type Phase = { kind: "idle" } | { kind: "submitting" } | { kind: "failed"; message: string; retryVerifyId?: string } | { kind: "settled"; change: number; paymentId: string | null };
export type PaymentMode = "amount" | "shares";
/** GET /api/payments/next-share (payment.nextShareTx). */
type NextShare = { index: number; count: number; amount: string; outstanding: string; remainingParts: number; last: boolean };
type Received = { id: string; amount: number; share: string | null; change: number };

const MIN_SHARES = 2;
const MAX_SHARES = 12;
const REARM_MS = 700;

/**
 * Counter payment against the server's order. Flow: POST /api/payments (PENDING)
 * -> POST /api/payments/:id/verify. If verification fails after the payment was
 * created, "Retry" re-verifies THAT payment (never creates a second one).
 *
 * One amount (the whole balance, or a custom part of it), or equal shares: the
 * bill is shared by 2-12 people and each pays "Share k of n", worked out by the
 * server from what is still due (the last share takes the paisa remainder). Any
 * method per share; cash may be more than the share (change). A payment the
 * till started but never confirmed (restart, lost answer) is shown first, to
 * confirm or decline — never charged again. Each confirmed part payment has its
 * acknowledgment (/pos/payment/:id); the receipt with the invoice is printed
 * once the bill is paid in full.
 */
/** `initialMethod`: the method chosen on the till's "Pay by" row (UI phase 3); the cashier can still change it here. */
export function PaymentDialog({ orderId, onClose, onSettled, initialMode = "amount", initialMethod = "CASH" }: { orderId: string; onClose: () => void; onSettled: (order: OrderDTO, change: number) => void; initialMode?: PaymentMode; initialMethod?: CounterMethod }) {
  const [order, setOrder] = useState<OrderDTO | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [mode, setMode] = useState<PaymentMode>(initialMode);
  const [shareCount, setShareCount] = useState(MIN_SHARES);
  const [next, setNext] = useState<NextShare | null>(null);
  const [nextError, setNextError] = useState<string | null>(null);
  const [method, setMethod] = useState<CounterMethod>(initialMethod);
  // C / D / U / W choose the method while the cursor is not in a field (METHOD_KEYS); the latest rules via a ref.
  const chooseRef = useRef<((m: CounterMethod) => void) | null>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || (e.target as HTMLElement)?.closest("input, textarea, select")) return;
      const m = (Object.entries(METHOD_KEYS) as Array<[CounterMethod, string]>).find(([, k]) => k === e.key.toUpperCase());
      if (m && chooseRef.current) { e.preventDefault(); chooseRef.current(m[0]); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const [tendered, setTendered] = useState("");
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [received, setReceived] = useState<Received | null>(null);
  const [resolving, setResolving] = useState<string | null>(null);
  /** UPI: the charge the cashier confirmed seeing in the café's merchant app (amount + bill state); any change asks again. */
  const [upiSeenFor, setUpiSeenFor] = useState<string | null>(null);
  const inFlight = useRef(false);
  /** Charge is disabled for a moment after a part payment: the second click of a double click never takes the rest. */
  const [coolingDown, setCoolingDown] = useState(false);
  const coolTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (coolTimer.current) clearTimeout(coolTimer.current); }, []);
  /** One key (and one frozen request) per charge intent: a retry after a lost answer replays that payment server-side. */
  const attempt = useRef<{ intent: string; key: string; body: Record<string, unknown> } | null>(null);

  const adopt = useCallback((o: OrderDTO) => {
    setOrder(o);
    const shares = paidShares(o.payments);
    // A bill already being paid in shares stays in shares (after a restart too): the plan is on its payments.
    if (shares.length) {
      setMode("shares");
      setShareCount(shares[0].shareCount!);
    }
    setTendered(String(amountDue(toNumber(o.total), o.payments as never)));
  }, []);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      adopt(await api<OrderDTO>(`/api/orders/${orderId}`));
    } catch (e) {
      setLoadError(e);
    }
  }, [orderId, adopt]);
  useEffect(() => void load(), [load]);

  // The next equal share, from the server (what is due now and the shares already collected).
  const collectedKey = order ? (order.payments ?? []).filter((p) => p.status === "SUCCESS" || p.status === "PARTIAL").map((p) => p.id).join(",") + `|${order.total}` : "";
  useEffect(() => {
    if (mode !== "shares" || !order || order.status === "PAID") return;
    let live = true;
    setNext(null);
    setNextError(null);
    api<NextShare>("/api/payments/next-share", { query: { orderId: order.id, count: shareCount } })
      .then((n) => {
        if (!live) return;
        setNext(n);
        setTendered(n.amount);
      })
      .catch((e) => live && setNextError(describeError(e)));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- refetch when the plan or the collected payments change
  }, [mode, shareCount, order?.id, collectedKey]);

  if (loadError) return <Dialog open onClose={onClose} title="Payment"><ErrorState error={loadError} onRetry={load} compact /></Dialog>;
  if (!order) return <Dialog open onClose={onClose} title="Payment"><LoadingState label="Loading order…" /></Dialog>;

  const total = toNumber(order.total);
  const payments = (order.payments ?? []) as PaymentDTO[];
  const due = amountDue(total, payments as Array<PaymentDTO & { amount: number | string }>);
  const shares = paidShares(payments);
  const sharesLocked = shares.length > 0;
  const shareAmount = next ? toNumber(next.amount) : 0;
  const target = mode === "shares" ? shareAmount : due;
  const plan = planPayment({ due: target, method, tendered: Number(tendered) });
  const shortCash = mode === "shares" && method === "CASH" && Number(tendered) < shareAmount;
  const planError = mode === "shares" && !next ? nextError ?? "Working out the share…" : shortCash ? "Cash received is less than this share" : plan.error;
  const retrying = phase.kind === "failed" && Boolean(phase.retryVerifyId);
  const pending = unconfirmedCounterPayments(payments).filter((p) => !(phase.kind === "failed" && p.id === phase.retryVerifyId));
  const settled = phase.kind === "settled";
  const collected = payments.filter((p) => p.status === "SUCCESS" || p.status === "PARTIAL");
  // Counter UPI is paid to the café's own merchant account, which RESTORA cannot see: staff check the merchant app first.
  const upiKey = `${plan.amount}|${collectedKey}|${next?.index ?? "-"}`;
  const needsUpiCheck = method === "UPI" && upiSeenFor !== upiKey;

  async function verify(paymentId: string) {
    const res = await api<{ payment: PaymentDTO; orderSettled: boolean }>(`/api/payments/${paymentId}/verify`, { method: "POST", body: {} });
    if (res.payment.status === "FAILED") throw new PaymentDeclined();
    if (res.payment.status !== "SUCCESS") throw new Error("The payment was not confirmed.");
    return res;
  }

  async function afterConfirmed(res: { payment: PaymentDTO; orderSettled: boolean }, change: number) {
    const fresh = await api<OrderDTO>(`/api/orders/${orderId}`);
    setOrder(fresh);
    const paid: Received = { id: res.payment.id, amount: toNumber(res.payment.amount), share: shareLabel(res.payment), change };
    if (res.orderSettled || fresh.status === "PAID") {
      setPhase({ kind: "settled", change, paymentId: paid.id });
      onSettled(fresh, change);
    } else {
      // Part paid: stay open for the remaining balance (or the next share).
      setNext(null);
      setReceived(paid);
      setCoolingDown(true);
      if (coolTimer.current) clearTimeout(coolTimer.current);
      coolTimer.current = setTimeout(() => setCoolingDown(false), REARM_MS);
      setPhase({ kind: "idle" });
      setTendered(String(amountDue(toNumber(fresh.total), fresh.payments as never)));
    }
  }

  async function submit(retryVerifyId?: string) {
    if (inFlight.current || (!retryVerifyId && (planError || pending.length > 0 || coolingDown))) return;
    inFlight.current = true;
    setPhase({ kind: "submitting" });
    setReceived(null);
    let createdId = retryVerifyId;
    try {
      if (!createdId) {
        const share = mode === "shares" && next ? { index: next.index, count: next.count } : undefined;
        const intent = `${method}:${plan.amount}:${share ? `${share.index}/${share.count}` : "-"}`;
        if (!attempt.current || attempt.current.intent !== intent) {
          const cash = method === "CASH" && Number(tendered) >= plan.amount ? { tendered: Number(tendered) } : {};
          attempt.current = { intent, key: newIdempotencyKey("pay"), body: { orderId, method, amount: plan.amount, ...(share ? { share } : {}), ...cash } };
        }
        const p = await api<PaymentDTO>("/api/payments", { method: "POST", body: attempt.current.body, idempotencyKey: attempt.current.key });
        createdId = p.id;
      }
      const res = await verify(createdId);
      attempt.current = null; // confirmed: the next charge is a new intent
      await afterConfirmed(res, retryVerifyId ? 0 : plan.change);
    } catch (e) {
      // A declined payment is final — allow a fresh attempt. Anything else: re-verify the same payment.
      if (e instanceof PaymentDeclined) attempt.current = null; // declined is final: a new attempt is a new payment
      setPhase({ kind: "failed", message: describeError(e), retryVerifyId: e instanceof PaymentDeclined ? undefined : createdId });
      // A payment the server may have created although its answer was lost shows up as unconfirmed, never charged twice.
      if (!createdId) void api<OrderDTO>(`/api/orders/${orderId}`).then(setOrder, () => undefined);
    } finally {
      inFlight.current = false;
    }
  }

  /** A payment the till started earlier: the cashier says whether the money was received. */
  async function resolvePending(p: PaymentDTO, receivedIt: boolean) {
    if (inFlight.current) return;
    inFlight.current = true;
    setResolving(p.id);
    try {
      if (receivedIt) {
        const res = await verify(p.id);
        await afterConfirmed(res, 0);
      } else {
        await api(`/api/payments/${p.id}/decline`, { method: "POST", body: { reason: "Not received at the counter" } });
        setOrder(await api<OrderDTO>(`/api/orders/${orderId}`));
      }
    } catch (e) {
      setPhase({ kind: "failed", message: describeError(e) });
    } finally {
      inFlight.current = false;
      setResolving(null);
    }
  }

  const quick = method === "CASH" && target > 0 ? [...new Set([target, Math.ceil(target / 100) * 100, Math.ceil(target / 500) * 500, 2000].filter((v) => v >= target))].slice(0, 4) : [];
  const busy = phase.kind === "submitting" || resolving !== null;
  chooseRef.current = busy || retrying ? null : (m) => { setMethod(m); if (m !== "CASH") setTendered(String(target)); };
  const hint = planError ?? (method === "CASH" && plan.change > 0 ? `Change to return: ${formatMoney(plan.change)}` : plan.amount < due ? `Partial payment — ${formatMoney(Math.round((due - plan.amount) * 100) / 100)} will remain` : " ");

  return (
    <Dialog
      open
      onClose={busy ? () => undefined : onClose}
      title="Take payment"
      description={`${withToken(`Order #${order.id.slice(-6).toUpperCase()}`, order.token)} · total ${formatMoney(total)}`}
      footer={
        settled ? (
          <Button variant="primary" size="lg" onClick={onClose} data-autofocus>Done</Button>
        ) : retrying && phase.kind === "failed" ? (
          <Button variant="primary" size="lg" onClick={() => submit(phase.retryVerifyId)}>Retry confirmation</Button>
        ) : (
          <Button variant="success" size="xl" onClick={() => submit()} disabled={Boolean(planError) || due <= 0 || pending.length > 0 || resolving !== null || coolingDown || needsUpiCheck} loading={phase.kind === "submitting"}>
            Charge {formatMoney(plan.amount || 0)}{mode === "shares" && next ? ` · Share ${next.index} of ${next.count}` : ""}
          </Button>
        )
      }
    >
      {settled ? (
        <div role="status" className="space-y-2 text-center">
          <p className="text-lg font-semibold text-ok-500">Paid in full</p>
          {phase.change > 0 && <p className="text-2xl font-semibold tabular-nums">Change {formatMoney(phase.change)}</p>}
          {/* Owner, 2026-11-19: the bill prints by itself when an automatic bill printer is set up; else one click. */}
          <BillPrintStatus orderId={order.id} outletId={order.outletId} />
          {collected.length > 1 && phase.paymentId && (
            <a href={`/pos/payment/${phase.paymentId}`} className="ml-4 inline-block text-sm font-medium text-brand-700 hover:underline">Last payment acknowledgment</a>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex items-baseline justify-between rounded-md bg-ink-100 px-3 py-2">
            <span className="text-sm text-ink-700">Amount due</span>
            <span className="text-2xl font-semibold tabular-nums" data-testid="amount-due">{formatMoney(due)}</span>
          </div>

          {pending.length > 0 && (
            <div role="alert" className="space-y-2 rounded-md border border-warn-500 bg-warn-50 px-3 py-2 text-sm">
              <p className="font-semibold">A payment was started but not confirmed. Was it received? Do not charge the guest again.</p>
              {pending.map((p) => (
                <div key={p.id} className="flex flex-wrap items-center justify-between gap-2">
                  <span className="tabular-nums">{formatMoney(p.amount)} · {humanize(p.method)}{shareLabel(p) ? ` · ${shareLabel(p)}` : ""}</span>
                  <span className="flex gap-2">
                    <Button size="sm" variant="primary" onClick={() => void resolvePending(p, true)} loading={resolving === p.id} disabled={resolving !== null}>Received — confirm</Button>
                    <Button size="sm" onClick={() => void resolvePending(p, false)} disabled={resolving !== null}>Not received</Button>
                  </span>
                </div>
              ))}
            </div>
          )}

          {received && (
            <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-ok-500 bg-ok-50 px-3 py-2 text-sm">
              <span>
                Received {formatMoney(received.amount)}{received.share ? ` · ${received.share}` : ""}
                {received.change > 0 ? ` · change ${formatMoney(received.change)}` : ""}. {formatMoney(due)} still due.
              </span>
              <a href={`/pos/payment/${received.id}`} className="font-medium text-brand-700 hover:underline">Print acknowledgment</a>
            </div>
          )}

          <div role="radiogroup" aria-label="How the bill is paid" className="grid grid-cols-2 gap-2">
            {([["amount", "One amount"], ["shares", "Equal shares"]] as const).map(([m, label]) => (
              <button
                key={m}
                type="button"
                role="radio"
                aria-checked={mode === m}
                disabled={busy || retrying}
                onClick={() => {
                  setMode(m);
                  if (m === "amount") setTendered(String(due));
                }}
                className={`h-10 rounded-md border text-sm font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 ${mode === m ? "border-brand-600 bg-brand-50" : "border-ink-300 hover:bg-ink-100"}`}
              >
                {label}
              </button>
            ))}
          </div>

          {mode === "shares" && (
            <div className="space-y-2 rounded-md border border-ink-200 p-3 text-sm" aria-label="Equal shares">
              <div className="flex items-center justify-between gap-2">
                <span id="share-count-label">Shared by</span>
                <span className="flex items-center gap-1" role="group" aria-labelledby="share-count-label">
                  <Button size="sm" aria-label="One person fewer" onClick={() => setShareCount((c) => Math.max(MIN_SHARES, c - 1))} disabled={sharesLocked || shareCount <= MIN_SHARES || busy}>−</Button>
                  <output aria-label="Number of shares" className="w-8 text-center tabular-nums">{shareCount}</output>
                  <Button size="sm" aria-label="One person more" onClick={() => setShareCount((c) => Math.min(MAX_SHARES, c + 1))} disabled={sharesLocked || shareCount >= MAX_SHARES || busy}>+</Button>
                  <span className="ml-1">people</span>
                </span>
              </div>
              {sharesLocked && <p className="text-xs text-ink-600">The number of shares is fixed once a share is paid.</p>}
              <ul className="space-y-0.5" aria-label="Shares">
                {shares.map((p) => (
                  <li key={p.id} className="flex justify-between text-ink-700">
                    <span>{shareLabel(p)} · {humanize(p.method)} · paid</span>
                    <span className="tabular-nums">{formatMoney(p.amount)}</span>
                  </li>
                ))}
                {next && (
                  <li className="flex justify-between font-semibold" data-testid="next-share">
                    <span>Share {next.index} of {next.count}{next.last ? " · last share" : ""}</span>
                    <span className="tabular-nums">{formatMoney(next.amount)}</span>
                  </li>
                )}
                {next && !next.last && next.remainingParts > 1 && (
                  <li className="text-xs text-ink-600">Then {next.remainingParts - 1} more {next.remainingParts - 1 === 1 ? "share" : "shares"}; the last one takes any paisa left over.</li>
                )}
              </ul>
            </div>
          )}

          <div role="radiogroup" aria-label="Payment method" className="grid grid-cols-3 gap-2 sm:grid-cols-5">
            {COUNTER_METHODS.map((m) => (
              <button
                key={m.value}
                type="button"
                role="radio"
                aria-checked={method === m.value}
                aria-keyshortcuts={METHOD_KEYS[m.value]}
                disabled={busy || retrying}
                onClick={() => {
                  setMethod(m.value);
                  if (m.value !== "CASH") setTendered(String(target));
                }}
                className={`h-12 rounded-md border text-sm font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 ${method === m.value ? "border-brand-600 bg-brand-50" : "border-ink-300 hover:bg-ink-100"}`}
              >
                {m.label}
                {METHOD_KEYS[m.value] && <kbd aria-hidden className="ml-1.5 rounded border border-ink-300 px-1 font-mono text-[11px] text-ink-500">{METHOD_KEYS[m.value]}</kbd>}
              </button>
            ))}
          </div>

          <label className="block">
            <span className="text-sm font-medium">{method === "CASH" ? "Cash received" : "Amount to charge"}</span>
            <input
              inputMode="decimal"
              value={tendered}
              onChange={(e) => setTendered(e.target.value.replace(/[^\d.]/g, ""))}
              readOnly={mode === "shares" && method !== "CASH"}
              aria-invalid={Boolean(planError)}
              aria-describedby="pay-hint"
              className="mt-1 h-12 w-full rounded-md border border-ink-300 px-3 text-lg tabular-nums read-only:bg-ink-100"
            />
          </label>
          {quick.length > 0 && (
            <div className="flex flex-wrap gap-2" aria-label="Quick amounts">
              {quick.map((v) => (
                <Button key={v} size="sm" onClick={() => setTendered(String(v))}>{formatMoney(v)}</Button>
              ))}
            </div>
          )}
          <p id="pay-hint" className={`text-sm ${planError ? "text-bad-500" : "text-ink-700"}`}>{hint}</p>

          {method === "UPI" && !planError && plan.amount > 0 && (
            <label className="flex items-start gap-2 rounded-md border border-warn-100 bg-warn-50 px-3 py-2 text-sm">
              <input type="checkbox" className="mt-0.5 h-4 w-4" checked={upiSeenFor === upiKey} onChange={(e) => setUpiSeenFor(e.target.checked ? upiKey : null)} />
              <span>I checked the café&apos;s merchant app: <strong className="tabular-nums">{formatMoney(plan.amount)}</strong> was received. Do not record UPI before it shows there.</span>
            </label>
          )}

          {collected.length > 0 && (
            <ul className="space-y-0.5 border-t border-ink-200 pt-2 text-sm" aria-label="Payments received">
              {collected.map((p) => (
                <li key={p.id} className="flex items-center justify-between gap-2">
                  <span>{humanize(p.method)}{shareLabel(p) ? ` · ${shareLabel(p)}` : ""} <span className="tabular-nums">{formatMoney(p.amount)}</span></span>
                  <a href={`/pos/payment/${p.id}`} className="text-xs font-medium text-brand-700 hover:underline">Acknowledgment</a>
                </li>
              ))}
            </ul>
          )}

          {phase.kind === "failed" && (
            <p role="alert" className="rounded-md border border-bad-100 bg-bad-50 px-3 py-2 text-sm text-bad-700">
              {phase.message}
              {phase.retryVerifyId && " The payment was recorded as pending; retry confirmation — do not charge the guest again."}
            </p>
          )}
        </div>
      )}
    </Dialog>
  );
}
