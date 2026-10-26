/**
 * Acknowledgment of one payment towards a bill (services/bill.ts PaymentAck): what was received, how, and what is still
 * due. Never titled as a bill, receipt or invoice; while anything is due it says the bill is not settled.
 */
import type { PaymentAck } from "@/server/services/bill";
import { formatDateTime, formatMoney, humanize } from "@/lib/format";

function Row({ label, value, strong = false }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={`flex justify-between gap-4 ${strong ? "text-base font-bold" : "text-sm"}`}>
      <dt>{label}</dt>
      <dd className="tabular-nums">{value}</dd>
    </div>
  );
}

export function PaymentAckView({ ack }: { ack: PaymentAck }) {
  const tz = ack.restaurant.timezone;
  const p = ack.payment;
  return (
    <article aria-label={`Payment acknowledgment, order ${ack.orderRef}`} className="mx-auto w-full max-w-md bg-paper p-5 text-ink-900 print:max-w-none print:p-0">
      <header className="border-b border-dashed border-ink-300 pb-3 text-center">
        <p className="text-lg font-bold">{ack.restaurant.name}</p>
        <p className="text-sm">{ack.restaurant.outletName}</p>
      </header>
      <div className="border-b border-dashed border-ink-300 py-3 text-sm">
        <h2 className="text-base font-bold uppercase tracking-wide">Payment acknowledgment</h2>
        <p className="text-xs text-ink-600">Not a tax invoice</p>
        <p>Order <span className="font-mono font-semibold">#{ack.orderRef}</span>{ack.table ? ` · Table ${ack.table}` : ""}</p>
        <p className="text-ink-600">{formatDateTime(p.at, tz)}</p>
      </div>
      <dl className="space-y-1 border-b border-dashed border-ink-300 py-3" aria-label="Payment">
        {p.share && <p className="text-sm font-semibold" data-testid="ack-share">{p.share}</p>}
        <Row label={`Received · ${humanize(p.method)}`} value={formatMoney(p.amount)} strong />
        {p.tendered && <Row label="Cash handed over" value={formatMoney(p.tendered)} />}
        {p.change && <Row label="Change returned" value={formatMoney(p.change)} />}
        {p.status === "REFUNDED" && <p className="text-sm text-bad-700">This payment was refunded.</p>}
        {p.status === "PARTIAL" && <p className="text-sm text-warn-700">This payment was partly refunded.</p>}
      </dl>
      <dl className="space-y-1 py-3" aria-label="Bill balance">
        <Row label="Bill total" value={formatMoney(ack.billTotal)} />
        <Row label="Paid so far" value={formatMoney(ack.paid)} />
        {Number(ack.refunded) > 0 && <Row label="Refunded" value={`−${formatMoney(ack.refunded)}`} />}
        <Row label="Balance due" value={formatMoney(ack.balanceDue)} strong />
      </dl>
      <footer className="border-t border-dashed border-ink-300 pt-3 text-center text-sm">
        {ack.settled ? (
          <p data-testid="ack-state">Bill paid in full.{ack.invoiceNumber ? ` Invoice ${ack.invoiceNumber} is on the receipt.` : ""}</p>
        ) : (
          <p className="font-bold uppercase" data-testid="ack-state">Part payment · bill not settled</p>
        )}
      </footer>
    </article>
  );
}
