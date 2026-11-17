"use client";

import { useState } from "react";
import type { KdsTicket } from "@/features/kitchen/kds";
import { NO_EXPECTATIONS, RECALL_ACTION, canCancel, canRecall, needsTable, primaryAction, ticketLabel, ticketLateness, type PrepExpectations } from "@/features/kitchen/kds";
import type { KOTStatus } from "@/constants/enums";
import { formatElapsed, formatQty, shortRef } from "@/lib/format";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";

const URGENCY: Record<"normal" | "warn" | "late", string> = {
  normal: "border-ink-200",
  warn: "border-warn-500",
  late: "border-bad-500 ring-2 ring-bad-500/30",
};

/** One kitchen ticket: large type for monitors; actions follow the backend lifecycle. `justIn`: arrived while the board was open. */
export function TicketCard({ ticket, now, pending, canUpdate, onAction, expectations = NO_EXPECTATIONS, justIn = false }: { ticket: KdsTicket; now: number; pending: boolean; canUpdate: boolean; onAction: (to: KOTStatus) => void; expectations?: PrepExpectations; justIn?: boolean }) {
  const action = primaryAction(ticket.status);
  const { level, expected } = ticketLateness(ticket, now, expectations);
  const [confirmVoid, setConfirmVoid] = useState(false);
  return (
    // The accessible name stays "KOT n, <table / channel>" (what kitchen tooling and tests address a ticket by); the token
    // is the card's first, largest line and is announced with it through aria-describedby.
    <article aria-label={`KOT ${ticket.number}, ${ticketLabel(ticket)}`} aria-describedby={ticket.order?.token ? `kot-token-${ticket.id}` : undefined} className={`flex flex-col rounded-xl border-2 bg-paper shadow-xs ${justIn && level === "normal" ? "border-brand-500 ring-2 ring-brand-500/40" : URGENCY[level]}`}>
      <header className="flex items-start justify-between gap-2 border-b border-ink-100 px-3 py-2">
        <div>
          {ticket.order?.token && <p id={`kot-token-${ticket.id}`} data-testid="kot-token" className="text-2xl font-extrabold leading-tight tabular-nums">Token {ticket.order.token}</p>}
          <p className={ticket.order?.token ? "text-sm font-semibold leading-tight text-ink-700" : "text-lg font-bold leading-tight"}>
            KOT {ticket.number}
            {justIn && <span data-testid="kot-just-in" className="ml-2 inline-block rounded-md bg-brand-600 px-1.5 py-0.5 align-middle text-[11px] font-bold uppercase tracking-wide text-white motion-safe:animate-pulse">Just in</span>}
          </p>
          <p className="text-sm font-semibold text-ink-700">{ticketLabel(ticket)}{ticket.order?.covers ? ` · ${ticket.order.covers} pax` : ""}</p>
          {needsTable(ticket) && <p data-testid="kot-no-table" className="mt-1 inline-block rounded-md bg-warn-50 px-1.5 py-0.5 text-xs font-bold uppercase tracking-wide text-warn-700">No table yet — ask the counter</p>}
          <p className="font-mono text-xs text-ink-500">Order #{shortRef(ticket.orderId)}{ticket.station ? ` · ${ticket.station.name}` : ""}</p>
        </div>
        <div className="flex flex-col items-end gap-1">
          <span className="rounded-md border border-ink-200 bg-ink-50 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-ink-600">{ticket.status.replace("_", " ")}</span>
          <span className={`rounded-md px-2 py-1 text-sm font-bold tabular-nums ${level === "late" ? "bg-bad-500 text-white" : level === "warn" ? "bg-warn-50 text-warn-700" : "bg-ink-100 text-ink-700"}`} aria-label={`Waiting ${formatElapsed(ticket.createdAt, now)}`}>
            {formatElapsed(ticket.createdAt, now)}
          </span>
          {level === "late" && <span className="text-[11px] font-bold uppercase tracking-wide text-bad-600">Running late</span>}
          {expected !== null && ticket.status !== "READY" && <span className="text-[11px] text-ink-500" data-testid="kds-usual">usually ~{Math.round(expected)} min</span>}
        </div>
      </header>
      <ul className="flex-1 space-y-1.5 px-3 py-2">
        {ticket.items.map((i) => (
          <li key={i.id} className="text-base leading-snug">
            <span className="font-bold tabular-nums">{formatQty(i.qty)} ×</span> {i.name}
            {i.orderItem?.modifiers && i.orderItem.modifiers.length > 0 && <span className="block pl-6 text-sm text-ink-700">{i.orderItem.modifiers.map((m) => m.name).join(" · ")}</span>}
            {(i.notes || i.orderItem?.notes) && <span className="block pl-6 text-sm font-semibold italic text-warn-500">“{i.notes ?? i.orderItem?.notes}”</span>}
          </li>
        ))}
      </ul>
      {ticket.order?.notes && <p className="border-t border-ink-100 px-3 py-1.5 text-sm italic text-ink-700">Order note: {ticket.order.notes}</p>}
      {canUpdate && (
        <footer className="flex gap-2 border-t border-ink-100 p-2">
          {action && (
            <Button variant={action.to === "READY" ? "success" : "primary"} size="lg" className="flex-1" loading={pending} onClick={() => onAction(action.to)}>
              {action.label}
            </Button>
          )}
          {canCancel(ticket.status) && (
            <Button variant="ghost" size="lg" disabled={pending} onClick={() => setConfirmVoid(true)}>
              Void
            </Button>
          )}
          {/* Marked ready by mistake: one tap sends it back to "In progress" (reversible, so no confirmation). */}
          {canRecall(ticket.status) && (
            <Button variant="ghost" size="lg" disabled={pending} onClick={() => onAction(RECALL_ACTION.to)} title="Marked ready by mistake: send this ticket back to In progress">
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
