"use client";

import { allergenLabels, parseAllergens } from "@/domain/allergens";
import { useState } from "react";
import type { KdsTicket } from "@/features/kitchen/kds";
import { NO_EXPECTATIONS, RECALL_ACTION, WAIT_BAND_LABEL, canCancel, canRecall, canTickItems, isItemDone, itemProgress, needsTable, primaryAction, ticketLabel, ticketLateness, waitBand, type PrepExpectations, type WaitBand, paidWaitMinutes, paidWaitIsOverdue } from "@/features/kitchen/kds";
import type { KOTStatus } from "@/constants/enums";
import { formatElapsed, formatQty, shortRef } from "@/lib/format";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";

/** Prep-time lateness (per-dish expectations) still rings the whole card. */
const URGENCY: Record<"normal" | "warn" | "late", string> = {
  normal: "",
  warn: "ring-2 ring-warn-500/40",
  late: "ring-2 ring-bad-500/50",
};

/** Owner spec: the ticket's top header is coloured by how long it has waited (green < 5 min, amber 5–10, red > 10). */
const BAND: Record<WaitBand, { header: string; timer: string; label: string }> = {
  fresh: { header: "border-ok-500 bg-ok-50", timer: "bg-ok-500 text-white dark:text-ink-50", label: "text-ok-700" },
  waiting: { header: "border-warn-500 bg-warn-50", timer: "bg-vanilla-400 text-ink-900 dark:bg-warn-500 dark:text-ink-50", label: "text-warn-700" },
  overdue: { header: "border-bad-500 bg-bad-50", timer: "bg-bad-500 text-white dark:text-ink-50", label: "text-bad-700" },
};

/** One kitchen ticket: large type for monitors; actions follow the backend lifecycle. `justIn`: arrived while the board was open. */
/**
 * `onTellManager`: offered on a late ticket still being prepared (roadmap G-12); `managerTold` once it was sent.
 * `onToggleItem`: tick one dish done / not done while the ticket is being prepared (roadmap G-11).
 */
export function TicketCard({ ticket, now, pending, canUpdate, onAction, expectations = NO_EXPECTATIONS, justIn = false, onTellManager, managerTold = false, onToggleItem }: { ticket: KdsTicket; now: number; pending: boolean; canUpdate: boolean; onAction: (to: KOTStatus) => void; expectations?: PrepExpectations; justIn?: boolean; onTellManager?: () => void; managerTold?: boolean; onToggleItem?: (itemId: string, done: boolean) => void }) {
  const action = primaryAction(ticket.status);
  const { level, expected } = ticketLateness(ticket, now, expectations);
  const band = waitBand(ticket.createdAt, now);
  const paidWait = paidWaitMinutes(ticket, now);
  const [confirmVoid, setConfirmVoid] = useState(false);
  const ticking = canUpdate && Boolean(onToggleItem) && canTickItems(ticket.status);
  const progress = itemProgress(ticket);
  return (
    // The accessible name stays "KOT n, <table / channel>" (what kitchen tooling and tests address a ticket by); the token
    // is the card's first, largest line and is announced with it through aria-describedby.
    <article
      aria-label={`KOT ${ticket.number}, ${ticketLabel(ticket)}`}
      aria-describedby={ticket.order?.token ? `kot-token-${ticket.id}` : undefined}
      data-wait-band={band}
      className={`flex flex-col overflow-hidden rounded-xl bg-paper shadow-card ${justIn && level === "normal" ? "ring-2 ring-brand-500/60" : URGENCY[level]}`}
    >
      <header className={`flex items-start justify-between gap-3 border-t-[6px] px-3.5 pb-2.5 pt-2 ${BAND[band].header}`}>
        <div className="min-w-0">
          {ticket.order?.token && <p id={`kot-token-${ticket.id}`} data-testid="kot-token" className="text-2xl font-extrabold leading-tight text-ink-900">Token {ticket.order.token}</p>}
          <p className={ticket.order?.token ? "text-sm font-semibold leading-tight text-ink-700" : "text-xl font-extrabold leading-tight text-ink-900"}>
            KOT {ticket.number}
            {justIn && <span data-testid="kot-just-in" className="ml-2 inline-block rounded-md bg-action-brand px-1.5 py-0.5 align-middle text-[11px] font-bold uppercase tracking-wide text-white motion-safe:animate-pulse">Just in</span>}
          </p>
          <p className="truncate text-sm font-semibold text-ink-700">{ticketLabel(ticket)}{ticket.order?.covers ? ` · ${ticket.order.covers} pax` : ""}</p>
          {needsTable(ticket) && <p data-testid="kot-no-table" className="mt-1 inline-block rounded-md bg-paper px-1.5 py-0.5 text-xs font-bold uppercase tracking-wide text-warn-700">No table yet — ask the counter</p>}
          <p className="font-mono text-xs text-ink-500">Order #{shortRef(ticket.orderId)}{ticket.station ? ` · ${ticket.station.name}` : ""}</p>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">
          <span className={`rounded-lg px-2.5 py-1 text-lg font-extrabold ${BAND[band].timer}`} aria-label={`Waiting ${formatElapsed(ticket.createdAt, now)}`}>
            {formatElapsed(ticket.createdAt, now)}
          </span>
          <span data-testid="kot-wait-band" className={`text-[11px] font-bold uppercase tracking-wide ${BAND[band].label}`}>{WAIT_BAND_LABEL[band]}</span>
          <span className="rounded-md bg-paper/70 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-ink-600">{ticket.status.replace("_", " ")}</span>
          {paidWait !== null && (paidWaitIsOverdue(paidWait)
            ? <span data-testid="kot-paid-waiting" data-overdue="true" className="rounded-md bg-bad-600 px-1.5 py-0.5 text-[11px] font-bold uppercase tracking-wide text-white">Paid {paidWait} min ago: start it now</span>
            : <span data-testid="kot-paid-waiting" className="rounded-md bg-ok-100 px-1.5 py-0.5 text-[11px] font-bold uppercase tracking-wide text-ok-800">Paid: guest is waiting</span>)}
          {level === "late" && <span className="text-[11px] font-bold uppercase tracking-wide text-bad-700">Running late</span>}
          {expected !== null && ticket.status !== "READY" && <span className="text-[11px] text-ink-500" data-testid="kds-usual">usually ~{Math.round(expected)} min</span>}
          {canTickItems(ticket.status) && progress.total > 1 && <span data-testid="kot-progress" className="text-xs font-bold text-ink-700">{progress.done} of {progress.total} done</span>}
        </div>
      </header>
      <ul className="flex-1 space-y-2.5 px-3.5 py-3">
        {ticket.items.map((i) => {
          const cancelled = i.status === "CANCELLED";
          // Shown only while cooking: on a ready ticket every dish is done, and the pass reads it plainly.
          const done = !cancelled && canTickItems(ticket.status) && isItemDone(i.status);
          return (
          <li key={i.id} data-item-status={i.status} className="flex items-start gap-3">
            {/* Big, bold, inverted quantity: read from across the kitchen. */}
            <span className={`inline-flex h-10 min-w-[2.75rem] shrink-0 items-center justify-center rounded-lg px-2 text-xl font-extrabold ${done || cancelled ? "bg-ink-300 text-ink-700" : "bg-ink-900 text-paper"}`}>{formatQty(i.qty)} ×</span>{" "}
            <span className={`min-w-0 flex-1 pt-1.5 text-lg font-semibold leading-snug ${done || cancelled ? "text-ink-500 line-through decoration-2" : "text-ink-900"}`}>
              {i.name}
              {cancelled && <span className="ml-2 inline-block rounded bg-ink-200 px-1.5 py-0.5 align-middle text-[11px] font-bold uppercase tracking-wide text-ink-700 no-underline">Cancelled</span>}
              {done && <span className="ml-2 inline-block rounded bg-ok-100 px-1.5 py-0.5 align-middle text-[11px] font-bold uppercase tracking-wide text-ok-800 no-underline">Done</span>}
              {i.orderItem?.modifiers && i.orderItem.modifiers.length > 0 && <span className="block text-sm font-normal text-ink-700">{i.orderItem.modifiers.map((m) => m.name).join(" · ")}</span>}
              {(i.notes || i.orderItem?.notes) && <span className="block text-sm font-semibold italic text-warn-700">“{i.notes ?? i.orderItem?.notes}”</span>}
              {parseAllergens(i.orderItem?.menuItem?.allergens).length > 0 && <span data-testid="kot-allergy" className="block text-sm font-bold text-bad-700">Allergy: {allergenLabels(parseAllergens(i.orderItem?.menuItem?.allergens)).join(", ")}</span>}
            </span>
            {ticking && !cancelled && (
              <button
                type="button"
                aria-pressed={done}
                aria-label={done ? `${i.name}: done. Tap to mark not done` : `Mark ${i.name} done`}
                disabled={pending}
                onClick={() => onToggleItem?.(i.id, !done)}
                className={`inline-flex h-11 min-w-11 shrink-0 items-center justify-center rounded-lg border-2 px-2 text-sm font-bold outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500 disabled:opacity-50 ${done ? "border-ok-600 bg-ok-500 text-white" : "border-ink-300 bg-paper text-ink-700 hover:border-ink-400"}`}
              >
                {done ? "Done" : "Tick"}
              </button>
            )}
          </li>
          );
        })}
      </ul>
      {ticket.order?.notes && <p className="border-t border-ink-200 px-3.5 py-2 text-sm italic text-ink-700">Order note: {ticket.order.notes}</p>}
      {canUpdate && onTellManager && level === "late" && (
        <div className="border-t border-bad-200 bg-bad-50 px-2.5 py-2">
          <Button variant={managerTold ? "secondary" : "danger"} size="lg" className="w-full font-bold" disabled={pending || managerTold} onClick={onTellManager}>
            {managerTold ? "Manager told" : "Tell the manager"}
          </Button>
        </div>
      )}
      {canUpdate && (
        <footer className="flex gap-2 border-t border-ink-200 p-2.5">
          {action && (
            <Button variant={action.to === "READY" ? "success" : "primary"} size="xl" className="flex-1 text-lg font-bold" loading={pending} onClick={() => onAction(action.to)}>
              {action.label}
            </Button>
          )}
          {canCancel(ticket.status) && (
            <Button variant="ghost" size="xl" disabled={pending} onClick={() => setConfirmVoid(true)}>
              Void
            </Button>
          )}
          {/* Marked ready by mistake: one tap sends it back to "In progress" (reversible, so no confirmation). */}
          {canRecall(ticket.status) && (
            <Button variant="ghost" size="xl" disabled={pending} onClick={() => onAction(RECALL_ACTION.to)} title="Marked ready by mistake: send this ticket back to In progress">
              {RECALL_ACTION.label}
            </Button>
          )}
        </footer>
      )}
      <Dialog
        open={confirmVoid}
        onClose={() => setConfirmVoid(false)}
        title={`Void KOT ${ticket.number}?`}
        size="sm"
        footer={
          <>
            <Button onClick={() => setConfirmVoid(false)} data-autofocus>Keep ticket</Button>
            <Button
              variant="danger"
              onClick={() => {
                setConfirmVoid(false);
                onAction("CANCELLED");
              }}
            >
              Void KOT
            </Button>
          </>
        }
      >
        <p className="text-sm text-ink-700">The kitchen will stop preparing {ticketLabel(ticket)}. This cannot be undone from the KDS. The items stay on the bill until a manager removes them at the POS.</p>
      </Dialog>
    </article>
  );
}
