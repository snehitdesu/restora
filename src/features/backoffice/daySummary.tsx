"use client";

/**
 * Reports -> Day summary (Owner request 2026-11-22): the day's sales summary on screen, and printed on the outlet's
 * receipt printer in one tap (silently, like a bill), in the style of the Petpooja sales summary. Figures come from
 * GET /api/analytics/day-summary (services/daySummary.ts); printing is POST /api/print/reports/day-summary.
 */
import { useState } from "react";
import Link from "next/link";
import { api, ApiError, describeError } from "@/lib/api/client";
import { useQuery } from "@/lib/hooks/useApi";
import { useShell } from "@/lib/shellContext";
import { formatDate, formatMoney, humanize, isoDay } from "@/lib/format";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { Card, PageHeader } from "@/components/ui/Page";
import { ErrorState, LoadingState } from "@/components/ui/States";
import { Input } from "@/components/ui/Form";
import { useToast } from "@/components/ui/Toast";

export type DaySummaryView = {
  outlet: { id: string; name: string; address: string | null };
  businessDate: string;
  generatedAt: string;
  sales: { orders: number; covers: number; grossSales: number; discounts: number; refunds: number; refundsExTax: number; netSales: number; taxes: number; revenue: number };
  categories: Array<{ category: string; netSales: number }>;
  taxes: Array<{ ratePct: number; cgst: number; sgst: number; igst: number; unclassified: number; total: number }>;
  payments: Array<{ method: string; count: number; collected: number; refunded: number; net: number }>;
  paymentsTotal: number;
  metrics: { sales: number; averageSale: number | null; people: number; averagePerPerson: number | null };
  open: { orders: number; total: number; paid: number; balance: number };
  complimentary: { bills: number; value: number };
  cancelled: { orders: number; value: number };
  channels: Array<{ channel: string; orders: number; netAmount: number }>;
};

function Rows({ rows, empty }: { rows: Array<[string, React.ReactNode, boolean?]>; empty?: string }) {
  if (!rows.length) return <p className="text-sm text-ink-500">{empty ?? "Nothing recorded"}</p>;
  return (
    <dl className="divide-y divide-ink-100 text-sm">
      {rows.map(([label, value, strong], i) => (
        <div key={i} className={`flex items-baseline justify-between gap-3 py-1.5 ${strong ? "font-semibold text-ink-900" : "text-ink-700"}`}>
          <dt>{label}</dt>
          <dd className="tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function DaySummaryScreen() {
  const { outletId, outlet } = useShell();
  const today = isoDay(new Date(), outlet?.timezone);
  const [day, setDay] = useState(today);
  const q = useQuery<DaySummaryView>(outletId ? "/api/analytics/day-summary" : null, { outletId: outletId ?? undefined, businessDate: day });
  const toast = useToast();
  const [printing, setPrinting] = useState(false);
  const [noPrinter, setNoPrinter] = useState(false);

  const print = async () => {
    if (!outletId) return;
    setPrinting(true);
    try {
      const job = await api<{ status: string; lastError: string | null }>("/api/print/reports/day-summary", { method: "POST", body: { outletId, businessDate: day } });
      toast.show(job.status === "FAILED" ? `Not printed: ${job.lastError ?? "printer unavailable"}` : job.status === "SIMULATED" ? "Simulated printer: nothing printed on paper" : "Day summary sent to the printer", job.status === "FAILED" ? "bad" : "ok");
    } catch (e) {
      if (e instanceof ApiError && e.kind === "validation" && e.message.startsWith("No receipt printer")) setNoPrinter(true);
      else toast.show(describeError(e), "bad");
    } finally {
      setPrinting(false);
    }
  };

  const s = q.data;
  const money = (v: number) => formatMoney(v);
  return (
    <>
      <PageHeader title="Day summary" subtitle={`${outlet?.name ?? ""} · one business day, as printed on the receipt printer`}
        actions={
          <div className="flex flex-wrap items-center gap-2 print:hidden">
            <Link href="/reports" className="text-sm font-medium text-brand-700 hover:underline">All reports</Link>
            <Button variant="primary" onClick={print} loading={printing} disabled={!s}><Icon name="receipt" /> Print on receipt printer</Button>
          </div>
        } />
      <div className="mb-3 flex flex-wrap items-end gap-3 print:hidden">
        <label className="flex flex-col gap-0.5 text-xs text-ink-500">
          <span>Business day</span>
          <Input type="date" value={day} max={today} onChange={(e) => e.target.value && setDay(e.target.value)} aria-label="Business day" />
        </label>
        {noPrinter && (
          <p role="status" className="text-sm text-warn-700">
            No receipt printer is set up at this outlet. <button type="button" className="font-medium underline" onClick={() => window.print()}>Print from this browser</button> or set one up in Settings → Printers.
          </p>
        )}
      </div>
      {q.error ? <ErrorState error={q.error} onRetry={q.reload} /> : !s ? <LoadingState /> : (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card title={`Sales · ${formatDate(s.businessDate)}`}>
            <Rows rows={[
              ["Gross sales", money(s.sales.grossSales)],
              ["Discounts", money(-s.sales.discounts)],
              ["Sales return (ex-tax)", money(-s.sales.refundsExTax)],
              ["Net sales (ex-tax)", money(s.sales.netSales), true],
              ["Taxes", money(s.sales.taxes)],
              ["Refunds (incl. tax)", money(-s.sales.refunds)],
              ["Total revenue", money(s.sales.revenue), true],
              ["Payments (net of refunds)", money(s.paymentsTotal)],
              ["Balance due (open orders)", money(s.open.balance)],
            ]} />
          </Card>
          <Card title="Net sales by category">
            <Rows rows={s.categories.map((c) => [c.category, money(c.netSales)] as [string, string])} empty="No sales this day" />
          </Card>
          <Card title="Tax summary">
            <Rows rows={s.taxes.flatMap((t) => [
              ...(t.cgst || t.sgst ? ([[`CGST ${t.ratePct / 2}%`, money(t.cgst)], [`SGST ${t.ratePct / 2}%`, money(t.sgst)]] as Array<[string, string]>) : []),
              ...(t.igst ? ([[`IGST ${t.ratePct}%`, money(t.igst)]] as Array<[string, string]>) : []),
              ...(t.unclassified ? ([[`Tax ${t.ratePct}% (no GSTIN)`, money(t.unclassified)]] as Array<[string, string]>) : []),
            ])} empty="No tax charged" />
          </Card>
          <Card title="Payment summary">
            <Rows rows={[
              ...s.payments.flatMap((p) => [[`${humanize(p.method)} (${p.count})`, money(p.collected)] as [string, string], ...(p.refunded ? ([[`${humanize(p.method)} refunded`, money(-p.refunded)]] as Array<[string, string]>) : [])]),
              ...(s.payments.length ? ([["Payment total", money(s.paymentsTotal), true]] as Array<[string, string, boolean]>) : []),
            ]} empty="No payments" />
          </Card>
          <Card title="Sale metrics">
            <Rows rows={[
              ["Number of sales", s.metrics.sales],
              ["Average sale (ex-tax)", s.metrics.averageSale === null ? "No sales" : money(s.metrics.averageSale)],
              ["People (covers)", s.metrics.people],
              ["Average per person (ex-tax)", s.metrics.averagePerPerson === null ? "No covers" : money(s.metrics.averagePerPerson)],
              ["Open orders", s.open.orders],
              ["Open order total", money(s.open.total)],
              ["Open order paid", money(s.open.paid)],
              ["Open order balance", money(s.open.balance)],
            ]} />
          </Card>
          <Card title="Complimentary, cancelled and channels">
            <Rows rows={[
              ["Complimentary bills", s.complimentary.bills],
              ["Complimentary value", money(s.complimentary.value)],
              ["Cancelled orders", s.cancelled.orders],
              ["Cancelled value", money(s.cancelled.value)],
              ...s.channels.map((c) => [`${humanize(c.channel)} (${c.orders} orders)`, money(c.netAmount)] as [string, string]),
            ]} />
          </Card>
        </div>
      )}
    </>
  );
}
