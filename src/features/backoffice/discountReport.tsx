"use client";

/**
 * Reports -> Discounts (owner decision 2026-11-28: every discount has a reason). Discounts, staff meals and
 * complimentary items for a period, by reason and by person. Figures come from GET /api/orders/discount-report
 * (services/discountReport.ts), which reads the audit rows; nothing is stored separately.
 */
import { useMemo, useState } from "react";
import { useQuery } from "@/lib/hooks/useApi";
import { useShell } from "@/lib/shellContext";
import { formatMoney, isoDay } from "@/lib/format";
import { Card, PageHeader } from "@/components/ui/Page";
import { ErrorState, LoadingState } from "@/components/ui/States";
import { Input } from "@/components/ui/Form";
import type { DiscountReport } from "@/server/services/discountReport";

const KIND_LABEL = { DISCOUNT: "Discounts", STAFF_MEAL: "Staff meals", COMPLIMENTARY: "Complimentary" } as const;

export function DiscountReportScreen() {
  const { outletId, outlet } = useShell();
  const today = isoDay(new Date(), outlet?.timezone);
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  // The whole of both days, in the browser's reading of the date; the server only needs the instants.
  const range = useMemo(() => ({ from: new Date(`${from}T00:00:00`).toISOString(), to: new Date(`${to}T23:59:59.999`).toISOString() }), [from, to]);
  const q = useQuery<DiscountReport>(outletId ? "/api/orders/discount-report" : null, { outletId: outletId ?? undefined, ...range });

  return (
    <>
      <PageHeader title="Discounts" subtitle="Discounts, staff meals and complimentary items, by reason and by person" />
      <div className="mb-4 flex flex-wrap items-end gap-3 text-sm">
        <label className="block">From<Input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="block">To<Input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></label>
      </div>
      {q.loading && !q.data ? <LoadingState label="Loading discounts…" /> : q.error ? <ErrorState error={q.error} onRetry={q.reload} /> : q.data && (
        <div className="space-y-4" data-testid="discount-report">
          {q.data.truncated && <p role="status" className="rounded-md border border-warn-200 bg-warn-50 px-3 py-2 text-sm text-warn-700">Showing the first 5,000 changes of this period. Pick a shorter period for exact totals.</p>}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {(Object.keys(KIND_LABEL) as Array<keyof typeof KIND_LABEL>).map((k) => (
              <Card key={k} title={KIND_LABEL[k]}>
                <p className="text-2xl font-semibold tabular-nums">{formatMoney(q.data!.totals[k].amount)}</p>
                <p className="text-xs text-ink-500">{q.data!.totals[k].count} {q.data!.totals[k].count === 1 ? "time" : "times"}</p>
              </Card>
            ))}
          </div>
          <Card title="By reason">
            {q.data.byReason.length === 0 ? <p className="text-sm text-ink-500">No discounts in this period.</p> : (
              <table className="w-full text-sm"><thead><tr className="text-left text-ink-500"><th className="py-1">Reason</th><th className="py-1 text-right">Times</th><th className="py-1 text-right">Amount</th></tr></thead>
                <tbody>{q.data.byReason.map((r) => <tr key={r.key} className="border-t border-ink-100"><td className="py-1.5">{r.label}</td><td className="py-1.5 text-right tabular-nums">{r.count}</td><td className="py-1.5 text-right tabular-nums">{formatMoney(r.amount)}</td></tr>)}</tbody></table>
            )}
          </Card>
          <Card title="By person">
            {q.data.byPerson.length === 0 ? <p className="text-sm text-ink-500">No discounts in this period.</p> : (
              <table className="w-full text-sm"><thead><tr className="text-left text-ink-500"><th className="py-1">Who</th><th className="py-1 text-right">Times</th><th className="py-1 text-right">Discounts</th><th className="py-1 text-right">Staff meals</th><th className="py-1 text-right">Complimentary</th><th className="py-1 text-right">Total</th></tr></thead>
                <tbody>{q.data.byPerson.map((p) => <tr key={p.key} className="border-t border-ink-100"><td className="py-1.5">{p.label}</td><td className="py-1.5 text-right tabular-nums">{p.count}</td><td className="py-1.5 text-right tabular-nums">{formatMoney(p.kinds.DISCOUNT)}</td><td className="py-1.5 text-right tabular-nums">{formatMoney(p.kinds.STAFF_MEAL)}</td><td className="py-1.5 text-right tabular-nums">{formatMoney(p.kinds.COMPLIMENTARY)}</td><td className="py-1.5 text-right font-medium tabular-nums">{formatMoney(p.amount)}</td></tr>)}</tbody></table>
            )}
          </Card>
          <p className="text-xs text-ink-500">Discounts given before reasons were required show as &ldquo;No reason recorded&rdquo;.</p>
        </div>
      )}
    </>
  );
}
