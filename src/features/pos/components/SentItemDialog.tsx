"use client";

/**
 * Remove an item that was sent to the kitchen but not started (owner decision 2026-11-28, orders.ts cancelSentItem).
 * A reason is required. A manager removes it directly. At the till, the server answers APPROVAL_REQUIRED and a manager
 * approves in place with their PIN (docs/staff-pin-login.md): a one-shot token for exactly this item, used in the
 * retried request and audited under both names. Elsewhere the cashier is told to ask a manager to do it.
 * The kitchen printer gets a VOID slip for just this item.
 */
import { useState } from "react";
import { api, ApiError, describeError } from "@/lib/api/client";
import { formatMoney, formatQty, humanize } from "@/lib/format";
import type { OrderItemDTO } from "@/features/pos/types";
import { PinPad, type PinProfile } from "@/features/pos/components/PinLockScreen";
import { PIN_MIN_LENGTH } from "@/constants/auth";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { useToast } from "@/components/ui/Toast";

type Need = { code: "APPROVAL_REQUIRED"; approvalScope: "order.cancel_sent"; targetId: string };
const needsApproval = (e: unknown): Need | null => {
  const d = e instanceof ApiError && e.status === 403 ? (e.details as Partial<Need> | undefined) : undefined;
  return d?.code === "APPROVAL_REQUIRED" && typeof d.targetId === "string" ? (d as Need) : null;
};

export function SentItemDialog({ item, onClose, onChanged }: { item: OrderItemDTO; onClose: () => void; onChanged: () => Promise<unknown> }) {
  const toast = useToast();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState<"remove" | "approve" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [need, setNeed] = useState<Need | null>(null);
  const [approvers, setApprovers] = useState<PinProfile[] | null | undefined>(undefined); // undefined: not asked; null: not a terminal
  const [approver, setApprover] = useState<PinProfile | null>(null);
  const [pin, setPin] = useState("");
  const ready = reason.trim().length >= 3;

  async function remove(approvalToken?: string) {
    if (!ready) return;
    setBusy("remove");
    setError(null);
    try {
      await api(`/api/orders/items/${item.id}/cancel-sent`, { method: "POST", body: { reason: reason.trim(), ...(approvalToken ? { approvalToken } : {}) } });
      await onChanged();
      toast.show(`${item.name} removed. The kitchen is told.`, "ok");
      onClose();
    } catch (e) {
      const n = needsApproval(e);
      if (n && !approvalToken) {
        setNeed(n);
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
  }

  async function approve() {
    if (!need || !approver || pin.length < PIN_MIN_LENGTH || busy) return;
    const secret = pin;
    setPin("");
    setBusy("approve");
    setError(null);
    try {
      const grant = await api<{ token: string }>("/api/auth/pin/approve", { method: "POST", body: { approverId: approver.id, pin: secret, scope: need.approvalScope, targetId: need.targetId } });
      setBusy(null);
      await remove(grant.token);
    } catch (e) {
      setBusy(null);
      if (e instanceof ApiError && e.status === 429) setError(`Too many attempts. Try again in ${e.retryAfterSeconds ?? 60}s.`);
      else if (e instanceof ApiError && e.status === 401) setError(e.message || "PIN incorrect");
      else setError(describeError(e));
    }
  }

  const asking = need && approvers?.length;
  return (
    <Dialog
      open
      onClose={onClose}
      title={asking ? "Manager approval" : "Remove before cooking"}
      description={`${formatQty(item.qty)} × ${item.name} · ${formatMoney(item.lineTotal)}. The kitchen has not started it. It comes off the bill and the kitchen gets a cancellation slip.`}
      size="sm"
      footer={asking
        ? <Button onClick={() => { setNeed(null); setApprover(null); setPin(""); setError(null); }} disabled={busy !== null}>Back</Button>
        : <>
            <Button onClick={onClose}>Keep it</Button>
            <Button variant="danger" onClick={() => void remove()} loading={busy === "remove"} disabled={!ready || busy !== null}>Remove item</Button>
          </>}
    >
      {asking ? (
        <div className="space-y-4" data-testid="sent-item-approval">
          <p role="alert" className="rounded-md border border-warn-100 bg-warn-50 px-3 py-2 text-sm text-warn-700">A manager must approve this with their PIN.</p>
          {error && <p role="alert" className="rounded-md border border-bad-100 bg-bad-50 px-3 py-2 text-sm text-bad-700">{error}</p>}
          {!approver ? (
            <ul className="grid grid-cols-1 gap-2" aria-label="Approvers">
              {approvers!.map((p) => (
                <li key={p.id}>
                  <button type="button" onClick={() => setApprover(p)} className="flex w-full items-center justify-between rounded-md border border-ink-200 bg-paper px-3 py-2 text-left text-sm hover:border-brand-400">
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
              <PinPad value={pin} onChange={setPin} onSubmit={() => void approve()} busy={busy !== null} label={`${approver.name}'s PIN`} />
            </form>
          )}
        </div>
      ) : (
        <>
          {need && approvers === null && <p role="alert" className="mb-3 rounded-md border border-warn-100 bg-warn-50 px-3 py-2 text-sm text-warn-700">Ask a manager to remove it from their own sign-in.</p>}
          <label className="block text-sm">
            Reason (required)
            <input id="sent-item-reason" name="reason" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} data-autofocus placeholder="e.g. guest changed their mind" className="mt-1 h-10 w-full rounded-md border border-ink-300 px-3 text-sm" />
          </label>
          {error && <p role="alert" className="mt-3 text-sm text-bad-600">{error}</p>}
        </>
      )}
    </Dialog>
  );
}
