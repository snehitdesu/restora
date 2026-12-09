"use client";

/**
 * The owner's overview cards (UI phase 2): sales by order type, how guests paid, tax charged and the watch list, each
 * a DataCard with its own ⓘ, period and refresh (services/ownerOverview.ts). Read-only.
 */
import { useState } from "react";
import Link from "next/link";
import { useQuery } from "@/lib/hooks/useApi";
import { formatMoney, humanize } from "@/lib/format";
import { DataCard } from "@/components/ui/Page";
import { ErrorState, LoadingState } from "@/components/ui/States";
import type { OwnerOverview as Overview, OverviewPeriod } from "@/server/services/ownerOverview";

const PERIODS: Array<{ value: OverviewPeriod; label: string }> = [
  { value: "today", label: "Today" },
  { value: "yesterday", label: "Yesterday" },
  { value: "week", label: "Last 7 days" },
  { value: "month", label: "Last 30 days" },
];

/** One period choice per card, so the owner can compare (today's sales next to the month's payment mix). */
function useOverview(outletId: string) {
  const [period, setPeriod] = useState<OverviewPeriod>("today");
  const q = useQuery<Overview>("/api/analytics/owner-overview", { outletId, period });
  return { period, setPeriod, q };
}

function Body({ q, children }: { q: ReturnType<typeof useOverview>["q"]; children: (d: Overview) => React.ReactNode }) {
  if (q.error) return <ErrorState error={q.error} onRetry={q.reload} compact />;
  if (!q.data) return <LoadingState />;
  return <>{children(q.data)}</>;
}

/** Payment method names as people say them (UPI, not "Upi"). */
const METHOD_NAMES: Record<string, string> = { CASH: "Cash", CARD: "Card", UPI: "UPI", WALLET: "Wallet", ONLINE: "Online", OTHER: "Other" };

const pct = (part: string, whole: string) => (Number(whole) > 0 ? Math.round((Number(part) / Number(whole)) * 100) : 0);

type WatchRow = { label: string; value: number; hint: string; href: string; rupees: number };
/**
 * UX plan §2: the watch list, largest rupee impact first (discounts, free bills, cancelled orders and refunds carry a
 * value; cancelled tickets and reprints, which have none, follow by count).
 */
export function watchRows(d: Pick<Overview, "watch" | "refunds">): WatchRow[] {
  const rows: WatchRow[] = [
    { label: "Bills with a discount", value: d.watch.discountedBills, hint: formatMoney(d.watch.discountTotal), href: "/reports/discounts", rupees: Number(d.watch.discountTotal) },
    { label: "Complimentary bills", value: d.watch.complimentaryBills, hint: d.watch.complimentaryValue !== undefined ? `${formatMoney(d.watch.complimentaryValue)} given free` : "₹0 with items", href: "/reports/discounts", rupees: Number(d.watch.complimentaryValue ?? 0) },
    { label: "Cancelled orders", value: d.watch.cancelledOrders, hint: d.watch.cancelledValue !== undefined ? `${formatMoney(d.watch.cancelledValue)} of orders` : "Whole order", href: "/audit", rupees: Number(d.watch.cancelledValue ?? 0) },
    { label: "Refunds", value: d.refunds.count, hint: formatMoney(d.refunds.amount), href: "/finance/payments", rupees: Number(d.refunds.amount) },
    { label: "Cancelled KOTs", value: d.watch.cancelledKots, hint: "Kitchen tickets", href: "/audit", rupees: -1 },
    { label: "Reprints", value: d.watch.reprints, hint: "Bills and tickets", href: "/settings/printers", rupees: -2 },
  ];
  return rows.sort((a, b) => b.rupees - a.rupees || b.value - a.value);
}

export function OwnerOverviewCards({ outletId }: { outletId: string }) {
  const sales = useOverview(outletId);
  const pay = useOverview(outletId);
  const tax = useOverview(outletId);
  const watch = useOverview(outletId);
  const card = (o: ReturnType<typeof useOverview>) => ({ period: { value: o.period, onChange: o.setPeriod, options: PERIODS }, onRefresh: o.q.reload, refreshing: o.q.loading });
  return (
    <section aria-label="Owner overview" className="grid gap-3 lg:grid-cols-2">
      <DataCard title="Sales by order type" info="Bills settled in the period, after discounts and before tax and refunds, split by how the guest ordered. QR orders count as dine in; online and Zomato / Swiggy orders as delivery." {...card(sales)} className="lg:col-span-2">
        <Body q={sales.q}>{(d) => (
          <div className="grid gap-3 sm:grid-cols-4">
            <div className="rounded-lg bg-vanilla-100 p-3">
              <p className="text-xs font-semibold uppercase tracking-eyebrow text-ink-600">All sales</p>
              <p className="mt-1 font-display text-2xl font-semibold tabular-nums text-ink-900">{formatMoney(d.totals.net)}</p>
              <p className="text-xs text-ink-600">{d.totals.orders} {d.totals.orders === 1 ? "bill" : "bills"} · {formatMoney(d.totals.billed)} with tax</p>
            </div>
            {d.channels.map((c) => (
              <div key={c.key} className="rounded-lg border border-ink-200 p-3">
                <p className="text-xs font-semibold uppercase tracking-eyebrow text-ink-600">{c.label}</p>
                <p className="mt-1 font-display text-xl font-semibold tabular-nums text-ink-900">{formatMoney(c.net)}</p>
                <p className="text-xs text-ink-600">{c.orders} {c.orders === 1 ? "bill" : "bills"} · {pct(c.net, d.totals.net)}%</p>
              </div>
            ))}
          </div>
        )}</Body>
      </DataCard>

      <DataCard title="How guests paid" info="Money taken in the period by payment method, and refunds made in the period. Aggregator orders paid to Zomato / Swiggy are not money taken at the outlet." {...card(pay)}>
        <Body q={pay.q}>{(d) => {
          const total = d.payments.reduce((a, p) => a + Number(p.amount), 0);
          return d.payments.length === 0 ? <p className="text-sm text-ink-600">No payments in this period.</p> : (
            <ul className="space-y-2.5">
              {d.payments.map((p) => (
                <li key={p.method}>
                  <div className="flex justify-between text-sm"><span className="text-ink-800">{METHOD_NAMES[p.method] ?? humanize(p.method)}</span><span className="tabular-nums font-medium text-ink-900">{formatMoney(p.amount)}</span></div>
                  <div className="mt-1 h-2 rounded-full bg-ink-100" aria-hidden><div className="h-2 rounded-full bg-brand-500" style={{ width: `${total ? Math.max(2, (Number(p.amount) / total) * 100) : 0}%` }} /></div>
                </li>
              ))}
              {d.refunds.count > 0 && <li className="flex justify-between border-t border-ink-100 pt-2 text-sm text-bad-700"><span>Refunds ({d.refunds.count})</span><span className="tabular-nums">−{formatMoney(d.refunds.amount)}</span></li>}
            </ul>
          );
        }}</Body>
      </DataCard>

      <DataCard title="Tax charged" info="Tax on the tax invoices issued in the period, by rate. Without a GSTIN it is tax charged, not GST: set the outlet's GSTIN in Settings → Outlets." {...card(tax)}>
        <Body q={tax.q}>{(d) => d.taxes.length === 0 ? <p className="text-sm text-ink-600">No taxed invoices in this period.</p> : (
          <ul className="space-y-1.5">
            {d.taxes.map((t) => (
              <li key={t.ratePct} className="flex justify-between text-sm">
                <span className="text-ink-800">{t.registered ? `GST ${t.ratePct}%` : `Tax ${t.ratePct}% (no GSTIN)`}</span>
                <span className="tabular-nums font-medium text-ink-900">{formatMoney(t.amount)}</span>
              </li>
            ))}
            <li className="flex justify-between border-t border-ink-100 pt-1.5 text-sm font-semibold"><span>Total</span><span className="tabular-nums">{formatMoney(d.taxes.reduce((a, t) => a + Number(t.amount), 0))}</span></li>
          </ul>
        )}</Body>
      </DataCard>

      <DataCard title="Watch list" info="Things worth a second look: discounts given, bills made free, cancelled orders and kitchen tickets, reprinted bills and tickets. A high number is not wrong in itself; open the report to see who and why." {...card(watch)} className="lg:col-span-2">
        <Body q={watch.q}>{(d) => (
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            {watchRows(d).map((w) => (
              <li key={w.label}>
                <Link href={w.href} className="block rounded-lg border border-ink-200 p-3 hover:border-brand-300 hover:bg-ink-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500">
                  <p className={`font-display text-2xl font-semibold tabular-nums ${w.value > 0 ? "text-warn-700" : "text-ink-900"}`}>{w.value}</p>
                  <p className="text-sm font-medium text-ink-800">{w.label}</p>
                  <p className="text-xs text-ink-600">{w.hint}</p>
                </Link>
              </li>
            ))}
          </ul>
        )}</Body>
      </DataCard>
    </section>
  );
}
