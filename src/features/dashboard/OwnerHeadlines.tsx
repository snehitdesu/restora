"use client";

/**
 * Owner Dashboard, Slice 1A: today's headlines for the selected outlet (services/ownerDashboard.ts via
 * GET /api/analytics/owner-headlines). Shown to holders of `dashboard.owner` (Owner, Admin).
 *
 * Every figure comes with its state and is never filled in: a comparison day that was not closed reads "No comparable
 * day", fewer than three closed same-weekday days read "Insufficient data", no paying order reads "No paying orders",
 * a bill without a payment record makes collected-against-billed "Incomplete" and withholds the gap.
 * The time the figures were read is always shown; Refresh reads them again.
 */
import Link from "next/link";
import { ApiError, describeError } from "@/lib/api/client";
import { useQuery } from "@/lib/hooks/useApi";
import { formatDate, formatDateTime, formatMoney } from "@/lib/format";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { MetricCard } from "@/components/ui/Page";
import { Skeleton } from "@/components/ui/States";
import type { OwnerDashboardHeadlines } from "@/server/services/ownerDashboard";

export const OWNER_HEADLINES_PATH = "/api/analytics/owner-headlines";

const COVERAGE: Record<OwnerDashboardHeadlines["h2"]["state"], { label: string; tone: "ok" | "warn" | "bad" | "neutral" }> = {
  COMPLETE: { label: "Complete", tone: "ok" },
  PARTIAL: { label: "Partial", tone: "warn" },
  INCOMPLETE: { label: "Incomplete", tone: "bad" },
  NO_SALES: { label: "No sales", tone: "neutral" },
};

const signedPct = (v: number) => `${v > 0 ? "+" : ""}${v.toFixed(1)}%`;

/** What the same-weekday comparison can honestly say. */
export function comparisonText(h1: OwnerDashboardHeadlines["h1"], timeZone?: string): string {
  const day = formatDate(h1.comparison.date, timeZone);
  // While today is open the earlier day is counted up to the same time of day (h1.basis), and it says so.
  const vs = h1.basis === "SAME_TIME" ? `vs same time on ${day}` : `vs ${day}`;
  if (h1.comparison.state === "OK") return `${signedPct(h1.comparison.changePct)} ${vs} (${formatMoney(h1.comparison.comparison)})`;
  if (h1.comparison.state === "NOT_CLOSED") return `No comparison: ${day} was not closed`;
  return `No comparable day: no sales on ${day}`;
}

export function trailingText(h1: OwnerDashboardHeadlines["h1"]): string {
  const t = h1.trailing;
  const what = h1.basis === "SAME_TIME" ? "4-week same-day average to this time" : "4-week same-day average";
  if (t.state === "OK") return `${what} ${formatMoney(t.average)} (${t.sample} closed days)`;
  return `4-week average: insufficient data (${t.eligible} of 3 closed days needed)`;
}

/** True when any figure could not be stated in full. */
export function hasIncompleteData(h: OwnerDashboardHeadlines): boolean {
  return h.h3.state === "INCOMPLETE" || h.h2.state === "INCOMPLETE" || h.h2.state === "PARTIAL" || h.h1.trailing.state === "INSUFFICIENT_DATA" || h.h1.comparison.state !== "OK";
}

function Header({ asOf, dayStatus, timeZone, loading, onRefresh }: { asOf?: string; dayStatus?: string; timeZone?: string; loading: boolean; onRefresh: () => void }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h2 id="owner-headlines-h" className="text-sm font-semibold tracking-[-0.01em] text-ink-900">Owner view · today</h2>
        <p role="status" aria-live="polite" className="text-xs text-ink-500">
          {asOf ? <>As of {formatDateTime(asOf, timeZone)}{dayStatus ? ` · day ${dayStatus === "CLOSED" ? "closed" : "still open, figures are changing"}` : ""}</> : loading ? "Loading today's figures…" : ""}
        </p>
      </div>
      <Button size="sm" onClick={onRefresh} loading={loading} aria-label="Refresh owner figures"><Icon name="refresh" /> Refresh</Button>
    </div>
  );
}

export function OwnerHeadlines({ outletId, timeZone }: { outletId: string; timeZone?: string }) {
  const q = useQuery<OwnerDashboardHeadlines>(OWNER_HEADLINES_PATH, { outletId });
  const h = q.data;

  if (q.error && !h) {
    const forbidden = q.error instanceof ApiError && q.error.kind === "forbidden";
    return (
      <section aria-labelledby="owner-headlines-h" className="space-y-3">
        <Header loading={q.loading} onRefresh={q.reload} timeZone={timeZone} />
        <div role="alert" className="rounded-xl border border-bad-200 bg-bad-50 px-4 py-3 text-sm text-bad-700">
          <p className="font-semibold">{forbidden ? "The owner view is not available to your role." : "Couldn't load today's owner figures."}</p>
          {!forbidden && <p className="mt-0.5">{describeError(q.error)} Use Refresh to try again; nothing else on this page is affected.</p>}
        </div>
      </section>
    );
  }

  if (!h) {
    return (
      <section aria-labelledby="owner-headlines-h" aria-busy="true" className="space-y-3">
        <Header loading onRefresh={q.reload} timeZone={timeZone} />
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-32 w-full rounded-xl" />)}
        </div>
      </section>
    );
  }

  const coverage = COVERAGE[h.h2.state];
  const incomplete = hasIncompleteData(h);
  return (
    <section aria-labelledby="owner-headlines-h" aria-busy={q.loading} className="space-y-3">
      <Header asOf={h.asOf} dayStatus={h.dayStatus} loading={q.loading} onRefresh={q.reload} timeZone={timeZone} />
      {Boolean(q.error) && <p role="alert" className="text-xs text-bad-700">Refresh failed ({describeError(q.error)}); showing the figures as of the time above.</p>}
      {h.empty ? (
        <div className="rounded-xl border border-ink-200/70 bg-paper px-4 py-6 text-center shadow-card">
          <p className="font-semibold text-ink-900">No sales yet today</p>
          <p className="mt-1 text-sm text-ink-500">The owner figures appear after the first bill of {formatDate(h.businessDate, timeZone)}. {trailingText(h.h1)}.</p>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <MetricCard emphasis tone="accent" icon="wallet" label="Net sales today (ex-tax)" value={formatMoney(h.h1.netSales)} href="/reports/day-summary"
              hint={<><span className="block">{comparisonText(h.h1, timeZone)}</span><span className="block">{trailingText(h.h1)}</span></>} />
            <MetricCard tone="accent" icon="chart" label="Average order value" value={h.aov.aov === null ? <span className="text-base font-normal text-ink-600">No paying orders</span> : formatMoney(h.aov.aov)}
              hint={`${h.aov.payingOrders} paying order${h.aov.payingOrders === 1 ? "" : "s"}${h.aov.zeroValueOrders ? ` · ${h.aov.zeroValueOrders} zero-value left out` : ""} · ex-tax, after discounts`} />
            <MetricCard tone={coverage.tone === "neutral" ? "neutral" : coverage.tone} icon="box" label="Recipe coverage" href="/recipes"
              value={<span className="inline-flex items-baseline gap-2">{h.h2.displayPct === null ? "—" : `${h.h2.displayPct}%`}<Badge dot tone={coverage.tone}>{coverage.label}</Badge></span>}
              hint={h.h2.state === "NO_SALES" ? "No sales to cover yet" : `${formatMoney(h.h2.coveredValue)} of ${formatMoney(h.h2.soldValue)} sold (before refunds) had a recipe cost${h.h2.uncoveredLines ? ` · ${h.h2.uncoveredLines} line${h.h2.uncoveredLines === 1 ? "" : "s"} without` : ""}`} />
            {h.h3.state === "COMPLETE" ? (
              <MetricCard tone={h.h3.gap === 0 ? "ok" : "warn"} icon="receipt" label="Collected vs billed" href="/finance/payments"
                value={h.h3.gap === 0 ? "Balanced" : `${h.h3.gap > 0 ? "+" : ""}${formatMoney(h.h3.gap)}`}
                hint={`Billed ${formatMoney(h.h3.billed)} · collected ${formatMoney(h.h3.netCollected)}${h.h3.refunded ? ` (after ${formatMoney(h.h3.refunded)} refunded)` : ""}${h.h3.excludedOrders ? ` · ${h.h3.excludedOrders} platform / manual / zero bills left out` : ""}`} />
            ) : (
              <MetricCard tone="bad" icon="receipt" label="Collected vs billed" value={<span className="text-base font-semibold text-bad-700">Incomplete</span>}
                hint={`${h.h3.incompleteOrders} bill${h.h3.incompleteOrders === 1 ? " has" : "s have"} no payment recorded, so the gap is not shown`} href="/finance/payments" />
            )}
          </div>
          {incomplete && (
            <p className="flex items-start gap-2 rounded-lg border border-warn-200 bg-warn-50 px-3 py-2 text-xs text-warn-700">
              <Icon name="alert" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>
                Some figures are incomplete and are labelled as such, never estimated. Close each business day on the{" "}
                <Link href="/finance/money-desk" className="font-medium underline underline-offset-2">Money desk</Link> so comparisons have closed days, and add recipes for dishes sold without one.
              </span>
            </p>
          )}
        </>
      )}
    </section>
  );
}
