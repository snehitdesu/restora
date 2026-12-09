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
import { formatDate, formatDateTime, formatMoney, formatKpiMoney } from "@/lib/format";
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
  if (h1.comparison.state === "PLANNED_CLOSURE") return `No comparison: ${day} was a planned closure (${h1.comparison.reason})`;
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
  // A planned closure (operating calendar) is a known reason, not missing data.
  const comparisonMissing = h.h1.comparison.state !== "OK" && h.h1.comparison.state !== "PLANNED_CLOSURE";
  return h.h3.state === "INCOMPLETE" || h.h2.state === "INCOMPLETE" || h.h2.state === "PARTIAL" || h.h1.trailing.state === "INSUFFICIENT_DATA" || comparisonMissing;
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
      {h.h1.todayClosure && (
        <p className="rounded-lg border border-info-200 bg-info-50 px-3 py-2 text-xs text-info-700">
          Planned closure today: {h.h1.todayClosure}. <Link href="/settings/closures" className="font-medium underline underline-offset-2">Operating calendar</Link>
        </p>
      )}
      {Boolean(q.error) && <p role="alert" className="text-xs text-bad-700">Refresh failed ({describeError(q.error)}); showing the figures as of the time above.</p>}
      {h.empty ? (
        <div className="rounded-xl border border-ink-200/70 bg-paper px-4 py-6 text-center shadow-card">
          <p className="font-semibold text-ink-900">No sales yet today</p>
          <p className="mt-1 text-sm text-ink-500">The owner figures appear after the first bill of {formatDate(h.businessDate, timeZone)}. {trailingText(h.h1)}.</p>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {/* Owner decision 2026-11-28: the headline is what was COLLECTED (tax included), the number the owner counts in the
                drawer and the bank. Net sales before tax is the second line, and average order value says it is before tax. */}
            {h.h3.state === "COMPLETE" ? (
              <MetricCard emphasis tone={h.h3.gap === 0 ? "accent" : "warn"} icon="wallet" label="Collected today (tax included)" href="/finance/payments"
                value={formatKpiMoney(h.h3.netCollected)}
                hint={<><span className="block">{h.h3.gap === 0 ? "Matches the bills (balanced)" : `Gap of ${h.h3.gap > 0 ? "+" : ""}${formatMoney(h.h3.gap)} against the bills`}</span>
                  <span className="block">{`Billed ${formatMoney(h.h3.billed)}${h.h3.refunded ? ` · after ${formatMoney(h.h3.refunded)} refunded` : ""}${h.h3.excludedOrders ? ` · ${h.h3.excludedOrders} platform / manual / zero bills left out` : ""}`}</span></>} />
            ) : (
              <MetricCard tone="bad" icon="wallet" label="Collected today (tax included)" value={<span className="text-base font-semibold text-bad-700">Incomplete</span>}
                hint={`${h.h3.incompleteOrders} bill${h.h3.incompleteOrders === 1 ? " has" : "s have"} no payment recorded, so the gap is not shown`} href="/finance/payments" />
            )}
            <MetricCard tone="accent" icon="chart" label="Net sales today (before tax)" value={formatKpiMoney(h.h1.netSales)} href="/reports/day-summary"
              hint={<><span className="block">{comparisonText(h.h1, timeZone)}</span><span className="block">{trailingText(h.h1)}</span></>} />
            <MetricCard tone="accent" icon="chart" label="Average order value (before tax)" value={h.aov.aov === null ? <span className="text-base font-normal text-ink-600">No paying orders</span> : formatMoney(h.aov.aov)}
              hint={`${h.aov.payingOrders} paying order${h.aov.payingOrders === 1 ? "" : "s"}${h.aov.zeroValueOrders ? ` · ${h.aov.zeroValueOrders} zero-value left out` : ""} · before tax, after discounts`} />
            <MetricCard tone={coverage.tone === "neutral" ? "neutral" : coverage.tone} icon="box" label="Recipe coverage" href="/recipes"
              value={<span className="inline-flex items-baseline gap-2">{h.h2.displayPct === null ? "—" : `${h.h2.displayPct}%`}<Badge dot tone={coverage.tone}>{coverage.label}</Badge></span>}
              hint={h.h2.state === "NO_SALES" ? "No sales to cover yet" : `${formatMoney(h.h2.coveredValue)} of ${formatMoney(h.h2.soldValue)} sold (before refunds) had a recipe cost${h.h2.uncoveredLines ? ` · ${h.h2.uncoveredLines} line${h.h2.uncoveredLines === 1 ? "" : "s"} without` : ""}`} />
          </div>
          <TargetStrip target={h.target} open={h.dayStatus === "OPEN"} />
          <CoverageNudge h2={h.h2} />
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

const GAP_REASON: Record<OwnerDashboardHeadlines["h2"]["gaps"][number]["reason"], { text: string; action: string | null }> = {
  NO_RECIPE: { text: "no recipe yet", action: "Add recipe" },
  NOT_COSTED: { text: "has a recipe, but the sale recorded no cost (check its stock and ingredients)", action: "Check recipe" },
  OPEN_ITEM: { text: "typed at the counter, not on the menu: add it to the menu to cost it", action: null },
};

/**
 * Roadmap G-24: when today's food-cost figures rest on part of the sales, name the dishes that sold without a recipe cost,
 * largest first, and what to do about each. Shown only while coverage is Partial or Incomplete.
 */
export function CoverageNudge({ h2 }: { h2: OwnerDashboardHeadlines["h2"] }) {
  if ((h2.state !== "PARTIAL" && h2.state !== "INCOMPLETE") || !h2.gaps?.length) return null;
  const more = h2.gapDishes - h2.gaps.length;
  return (
    <section aria-labelledby="coverage-nudge-h" data-testid="coverage-nudge" className="rounded-xl border border-warn-200 bg-warn-50 p-4">
      <h3 id="coverage-nudge-h" className="text-sm font-semibold text-ink-900">
        Firm up food cost: {h2.displayPct}% of today&apos;s sales carry a recipe cost
      </h3>
      <p className="mt-0.5 text-xs text-ink-600">
        These dishes sold today without one, largest first. Each one you fix makes the food-cost and margin figures more complete.
      </p>
      <ul className="mt-2 divide-y divide-warn-200/70">
        {h2.gaps.map((g) => {
          const reason = GAP_REASON[g.reason];
          return (
            <li key={g.menuItemId ?? `open:${g.name}`} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-1.5 text-sm">
              <span className="min-w-0">
                <span className="font-semibold text-ink-900">{g.name}</span>{" "}
                <span className="text-ink-700">{formatMoney(g.value)} today · {g.lines} line{g.lines === 1 ? "" : "s"}</span>
                <span className="block text-xs text-ink-600">{reason.text}</span>
              </span>
              {reason.action && <Link href="/recipes" className="shrink-0 text-xs font-semibold text-ink-900 underline underline-offset-2">{reason.action}</Link>}
            </li>
          );
        })}
      </ul>
      {more > 0 && <p className="mt-1 text-xs text-ink-600">…and {more} more dish{more === 1 ? "" : "es"}.</p>}
    </section>
  );
}

const TARGETS_HREF = "/settings/sales-targets";

/** Pace line while the day is open: where sales should be by now, from earlier same weekdays, or why that is not shown. */
export function paceText(pace: Extract<OwnerDashboardHeadlines["target"], { state: "SET" }>["pace"]): string | null {
  if (pace.state === "FINAL") return null;
  if (pace.state === "INSUFFICIENT_DATA") return `Expected by now: not enough history (${pace.eligible} of 3 closed same weekdays needed)`;
  const where = pace.ahead === 0 ? "on pace" : pace.ahead > 0 ? `${formatMoney(pace.ahead)} ahead` : `${formatMoney(-pace.ahead)} behind`;
  return `Expected by now ${formatMoney(pace.expectedByNow)} · ${where} (from ${pace.sample} earlier same weekdays)`;
}

/**
 * Slice 1C: today's net sales against the day's target. While the day is open it also shows where sales should be by
 * now (the same-time share of earlier same weekdays), with a marker on the bar; once closed the whole target applies.
 */
export function TargetStrip({ target, open }: { target: OwnerDashboardHeadlines["target"]; open: boolean }) {
  if (target.state === "NONE") {
    return (
      <p className="text-xs text-ink-500">
        No sales target for today. <Link href={TARGETS_HREF} className="font-medium text-ink-700 underline underline-offset-2">Set daily targets</Link>
      </p>
    );
  }
  const width = Math.min(100, Math.max(0, target.pct));
  const pace = paceText(target.pace);
  const marker = target.pace.state === "OK" ? Math.min(100, Math.max(0, target.pace.dayShare * 100)) : null;
  const source = target.source === "DATE" ? "set for this date" : "weekday target";
  const status = target.met
    ? `Target met${open ? "" : " for the day"}`
    : open ? `${formatMoney(target.remaining)} to go` : `Day closed ${formatMoney(target.remaining)} short`;
  return (
    <div className="rounded-xl border border-ink-200/70 bg-paper p-4 shadow-card">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <p className="text-sm text-ink-700">
          <span className="font-semibold text-ink-900">{formatMoney(target.achieved)}</span> of {formatMoney(target.target)} target
          <span className="text-ink-500"> ({source})</span>
        </p>
        <p className={`text-sm font-medium ${target.met ? "text-ok-700" : "text-ink-700"}`}>{target.displayPct}% · {status}</p>
      </div>
      <div role="progressbar" aria-label="Net sales against today's target" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(width)} aria-valuetext={`${target.displayPct}% of the target`}
        className="relative mt-2 h-2 overflow-hidden rounded-full bg-ink-100">
        <div className={`h-full rounded-full ${target.met ? "bg-ok-500" : "bg-brand-500"}`} style={{ width: `${width}%` }} />
        {marker !== null && <span aria-hidden="true" data-testid="pace-marker" className="absolute inset-y-0 w-0.5 bg-ink-700" style={{ left: `${marker}%` }} />}
      </div>
      {pace && <p className={`mt-1.5 text-xs ${target.pace.state === "OK" && target.pace.ahead < 0 ? "text-warn-700" : "text-ink-600"}`}>{pace}</p>}
      <p className="mt-1.5 text-xs text-ink-500">
        {open ? "The day is still open: these figures will change." : "Final for the closed day."}{" "}
        <Link href={TARGETS_HREF} className="underline underline-offset-2">Change targets</Link>
      </p>
    </div>
  );
}
