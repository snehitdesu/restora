"use client";

/**
 * Order discount at the till: a coupon code the guest gives (the server prices it, checks every rule and counts the
 * use) and/or a manual amount. The manual amount is the order's TOTAL discount, including any coupon on it.
 * `coupons` false (RESTORA Desktop: Growth is deferred, lib/edition.ts): the manual amount only.
 *
 * Above the cashier's limit (orderDiscountPolicy.ts) the server answers DISCOUNT_LIMIT. On an enrolled terminal a
 * manager then approves in place with their PIN (docs/staff-pin-login.md): one-shot token for exactly this order,
 * used in the retried request and audited under both names. Elsewhere the cashier is told to call a manager.
 */
import { useCallback, useEffect, useState } from "react";
import { api, ApiError, describeError } from "@/lib/api/client";
import { formatMoney, humanize, toNumber } from "@/lib/format";
import type { OrderDTO } from "@/features/pos/types";
import { PinPad, type PinProfile } from "@/features/pos/components/PinLockScreen";
import { PIN_MIN_LENGTH } from "@/constants/auth";
import { DISCOUNT_REASONS, discountReasonProblem, percentToAmount } from "@/domain/discountReasons";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { useToast } from "@/components/ui/Toast";

type AppliedCoupon = { code: string; name: string; amount: number; stackable: boolean } | null;
type LimitDetails = { code: "DISCOUNT_LIMIT"; discountPct: string; limitPct: number; approvalScope: "order.discount"; targetId: string };

const limitDetails = (e: unknown): LimitDetails | null => {
  const d = e instanceof ApiError && e.status === 403 ? (e.details as Partial<LimitDetails> | undefined) : undefined;
  return d?.code === "DISCOUNT_LIMIT" && typeof d.targetId === "string" ? (d as LimitDetails) : null;
};

export function DiscountDialog({ order, onClose, onChanged, coupons = true }: { order: OrderDTO; onClose: () => void; onChanged: () => Promise<unknown>; coupons?: boolean }) {
  const toast = useToast();
  const [coupon, setCoupon] = useState<AppliedCoupon | undefined>(undefined);
  const [code, setCode] = useState("");
  const [amount, setAmount] = useState(String(toNumber(order.discount) || ""));
  // Owner decision 2026-11-28: every discount has a reason; an amount or a percent of the bill before discount.
  const [mode, setMode] = useState<"amount" | "percent">("amount");
  const [pct, setPct] = useState("");
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const subtotal = toNumber(order.subtotal);
  const effectiveAmount = mode === "percent" ? percentToAmount(subtotal, Number(pct) || 0) : Number(amount) || 0;
  const [busy, setBusy] = useState<"apply" | "remove" | "amount" | "approve" | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Manager approval in place: the limit the server reported, the approvers this terminal lists, the chosen one.
  const [limit, setLimit] = useState<LimitDetails | null>(null);
  const [approvers, setApprovers] = useState<PinProfile[] | null | undefined>(undefined); // undefined: not asked; null: not a terminal
  const [approver, setApprover] = useState<PinProfile | null>(null);
  const [pin, setPin] = useState("");

  const load = useCallback(async () => {
    if (!coupons) return setCoupon(null);
    try {
      setCoupon((await api<{ coupon: AppliedCoupon }>(`/api/growth/orders/${order.id}/coupon`)).coupon);
    } catch {
      setCoupon(null); // no coupon support for this login: the manual amount still works
    }
  }, [order.id, coupons]);
  useEffect(() => { void load(); }, [load]);

  async function run(kind: "apply" | "remove" | "amount", fn: () => Promise<unknown>, done: string) {
    setBusy(kind);
    setError(null);
    try {
      await fn();
      await onChanged();
      toast.show(done, "ok");
      return true;
    } catch (e) {
      setError(describeError(e));
      return false;
    } finally {
      setBusy(null);
    }
  }
  const applyCode = async () => {
    if (await run("apply", () => api(`/api/growth/orders/${order.id}/coupon`, { method: "POST", body: { code: code.trim() } }), "Coupon applied")) {
      setCode("");
      await load();
    }
  };
  const removeCode = async () => {
    if (await run("remove", () => api(`/api/growth/orders/${order.id}/coupon/remove`, { method: "POST", body: {} }), "Coupon removed")) await load();
  };
  const applyAmount = async (approvalToken?: string) => {
    const problem = discountReasonProblem(reason, note, effectiveAmount);
    if (problem) return setError(problem);
    setBusy("amount");
    setError(null);
    try {
      await api(`/api/orders/${order.id}/discount`, { method: "POST", body: { amount: effectiveAmount, ...(effectiveAmount > 0 ? { reason, ...(note.trim() ? { note: note.trim() } : {}) } : {}), ...(approvalToken ? { approvalToken } : {}) } });
      await onChanged();
      toast.show(approvalToken ? "Discount applied with approval" : "Discount applied", "ok");
      onClose();
    } catch (e) {
      const d = limitDetails(e);
      if (d && !approvalToken) {
        setLimit(d);
        if (approvers === undefined) {
          try {
            setApprovers((await api<{ profiles: PinProfile[] }>("/api/auth/pin/profiles")).profiles);
          } catch {
            setApprovers(null); // not an enrolled terminal: no in-place approval here
          }
        }
      } else {
        setError(describeError(e));
      }
    } finally {
      setBusy(null);
    }
  };

  const approve = async () => {
    if (!limit || !approver || pin.length < PIN_MIN_LENGTH || busy) return;
    const secret = pin;
    setPin("");
    setBusy("approve");
    setError(null);
    try {
      const grant = await api<{ token: string }>("/api/auth/pin/approve", { method: "POST", body: { approverId: approver.id, pin: secret, scope: limit.approvalScope, targetId: limit.targetId } });
      setBusy(null);
      await applyAmount(grant.token);
    } catch (e) {
      setBusy(null);
      if (e instanceof ApiError && e.status === 429) setError(`Too many attempts. Try again in ${e.retryAfterSeconds ?? 60}s.`);
      else if (e instanceof ApiError && e.status === 401) setError(e.message || "PIN incorrect"); // a wrong PIN is not a dead session
      else setError(describeError(e));
    }
  };

  const limitNotice = limit && (
    <p role="alert" className="rounded-md border border-warn-100 bg-warn-50 px-3 py-2 text-sm text-warn-700" data-testid="discount-limit">
      {Number(limit.discountPct).toFixed(1)}% is above your limit of {limit.limitPct}%. {approvers?.length ? "A manager can approve it here with their PIN." : approvers === null ? "Ask a manager to apply it from their own sign-in." : approvers === undefined ? "Checking whether a manager can approve here…" : "Nobody with a PIN can approve at this terminal; ask a manager to apply it from their own sign-in."}
    </p>
  );

  return (
    <Dialog open onClose={onClose} title={limit && approvers?.length ? "Manager approval" : "Order discount"} size="sm"
      footer={limit && approvers?.length
        ? <Button onClick={() => { setLimit(null); setApprover(null); setPin(""); setError(null); }} disabled={busy !== null}>Back</Button>
        : <Button variant="primary" onClick={() => void applyAmount()} loading={busy === "amount"} disabled={busy !== null && busy !== "amount"}>Apply</Button>}>
      {limit && approvers?.length ? (
        <div className="space-y-4" data-testid="discount-approval">
          {limitNotice}
          {error && <p role="alert" className="rounded-md border border-bad-100 bg-bad-50 px-3 py-2 text-sm text-bad-700">{error}</p>}
          {!approver ? (
            <ul className="grid grid-cols-1 gap-2" aria-label="Approvers">
              {approvers.map((p) => (
                <li key={p.id}>
                  <button type="button" onClick={() => setApprover(p)} className="flex w-full items-center justify-between rounded-md border border-ink-200 bg-paper px-3 py-2 text-left text-sm hover:border-brand-400 hover:bg-brand-50">
                    <span className="font-medium text-ink-900">{p.name}</span>
                    <span className="text-xs text-ink-500">{p.roles.map(humanize).join(", ")}{p.locked && " · locked"}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <form onSubmit={(e) => { e.preventDefault(); void approve(); }} noValidate className="space-y-3">
              <div className="flex items-center justify-between text-sm">
                <span className="text-ink-600">Approving as <span className="font-medium text-ink-900">{approver.name}</span></span>
                <button type="button" className="font-medium text-brand-700 hover:underline" onClick={() => { setApprover(null); setPin(""); }}>Change</button>
              </div>
              <PinPad value={pin} onChange={setPin} onSubmit={() => void approve()} busy={busy === "approve" || busy === "amount"} label={`${approver.name}'s PIN`} />
            </form>
          )}
        </div>
      ) : (
      <div className="space-y-4">
        {limitNotice}
        {error && <p role="alert" className="rounded-md border border-bad-100 bg-bad-50 px-3 py-2 text-sm text-bad-700">{error}</p>}
        {coupons && <section aria-label="Coupon">
          <h3 className="text-sm font-medium text-ink-700">Coupon</h3>
          {coupon ? (
            <div className="mt-1 flex items-center justify-between gap-3 rounded-md bg-paper-warm px-3 py-2 text-sm">
              <span><span className="font-mono font-semibold text-ink-900">{coupon.code}</span> <span className="text-ink-500">{coupon.name}</span><br />−{formatMoney(coupon.amount)}</span>
              <Button size="sm" onClick={removeCode} loading={busy === "remove"} disabled={busy !== null && busy !== "remove"}>Remove</Button>
            </div>
          ) : (
            <form className="mt-1 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (code.trim()) void applyCode(); }}>
              <label className="sr-only" htmlFor="coupon-code">Coupon code</label>
              <input id="coupon-code" name="coupon" autoComplete="off" autoCapitalize="characters" value={code} onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""))} placeholder="Code from the guest" maxLength={20} data-autofocus className="h-10 min-w-0 flex-1 rounded-md border border-ink-300 px-3 font-mono text-sm uppercase" />
              <Button type="submit" loading={busy === "apply"} disabled={!code.trim() || (busy !== null && busy !== "apply")}>Use code</Button>
            </form>
          )}
        </section>}
        <div className="text-sm">
          <div className="flex items-center justify-between">
            <label htmlFor="discount-amount">{mode === "percent" ? "Discount percent (%)" : "Discount amount (₹)"}</label>
            <span role="group" aria-label="Enter as" className="inline-flex overflow-hidden rounded-md border border-ink-300 text-xs">
              <button type="button" aria-pressed={mode === "amount"} onClick={() => setMode("amount")} className={`px-2 py-1 ${mode === "amount" ? "bg-ink-900 text-paper" : "bg-paper text-ink-700"}`}>₹</button>
              <button type="button" aria-pressed={mode === "percent"} onClick={() => setMode("percent")} className={`px-2 py-1 ${mode === "percent" ? "bg-ink-900 text-paper" : "bg-paper text-ink-700"}`}>%</button>
            </span>
          </div>
          {mode === "percent"
            ? <input id="discount-amount" name="discountPct" inputMode="decimal" value={pct} onChange={(e) => setPct(e.target.value.replace(/[^\d.]/g, ""))} aria-describedby="discount-amount-hint" className="mt-1 h-10 w-full rounded-md border border-ink-300 px-3 text-sm" />
            : <input id="discount-amount" name="discount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ""))} aria-describedby="discount-amount-hint" className="mt-1 h-10 w-full rounded-md border border-ink-300 px-3 text-sm" />}
          <span id="discount-amount-hint" className="mt-1 block text-xs text-ink-500">
            {mode === "percent" ? `${Number(pct) > 0 ? `= ${formatMoney(effectiveAmount)} off the bill of ${formatMoney(subtotal)}. ` : ""}Percent of the bill before discount.` : coupon ? "The order's total discount, including the coupon above." : "A manual amount off the whole order."}
          </span>
        </div>
        <div className="text-sm">
          <label htmlFor="discount-reason">Why <span className="text-bad-700">(required)</span></label>
          <select id="discount-reason" name="reason" value={reason} onChange={(e) => setReason(e.target.value)} className="mt-1 h-10 w-full rounded-md border border-ink-300 bg-paper px-3 text-sm">
            <option value="">Choose a reason…</option>
            {DISCOUNT_REASONS.map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}
          </select>
          {reason === "STAFF_MEAL" || reason === "COMPLIMENTARY" ? <span className="mt-1 block text-xs text-ink-500">Counted apart from ordinary discounts in the discount report. A full discount is above a cashier&apos;s limit, so a manager approves it.</span> : null}
          {reason === "OTHER" && <input aria-label="Write the reason" name="note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} placeholder="Write the reason" className="mt-2 h-10 w-full rounded-md border border-ink-300 px-3 text-sm" />}
        </div>
      </div>
      )}
    </Dialog>
  );
}
