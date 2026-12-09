/**
 * Pure calculations for the Owner Dashboard headlines (Phase 1, Slice 1A).
 *
 * No database access, no permission checks, no I/O. Every function takes
 * already-loaded figures and returns a value with its state, so the rules can
 * be tested with hand-computed numbers (see tests/domain/dashboard-headlines.test.ts).
 *
 * Approved definitions this file implements (Owner Product Specification,
 * SD-1 to SD-64; Phase 1 specification sections 2-7):
 *  - AOV = (gross ex-tax − discounts ex-tax) ÷ settled orders with a non-zero
 *    ex-tax net value. Refunds are not subtracted. (SD-4 as amended by SD-15.)
 *  - Coverage = covered line value ÷ H1 net sales × 100, classified on the
 *    UNROUNDED value (SD-58). Complete ≥ 98, Partial ≥ 90 and < 98, else Incomplete.
 *  - Trailing average: same weekday, four weeks, at least 3 eligible closed days (SD-2).
 *  - H3 completeness: an eligible order with a positive amount due and no payment
 *    record (SUCCESS, PARTIAL or REFUNDED) makes H3 Incomplete (SD-57, SD-61).
 *
 * Money uses Prisma.Decimal throughout. Money is rounded to 2 dp only at the
 * output boundary; percentages to 2 dp for display, classification uses the
 * unrounded value.
 */
import { Prisma } from "@prisma/client";
import { D, type Decimalish, money } from "@/domain/money";

type Dec = Prisma.Decimal;

export const COVERAGE_COMPLETE_MIN = 98;
export const COVERAGE_PARTIAL_MIN = 90;
export const TRAILING_MIN_ELIGIBLE_DAYS = 3;

export type CoverageState = "COMPLETE" | "PARTIAL" | "INCOMPLETE" | "NO_SALES";

// ---------------------------------------------------------------------------
// AOV
// ---------------------------------------------------------------------------

export type AovOrder = {
  /** Order subtotal, ex-tax, before the order discount. */
  subtotal: Prisma.Decimal.Value;
  /** Order discount, ex-tax. */
  discount: Prisma.Decimal.Value;
};

export type AovResult = {
  /** null when there is no paying order: shown as "No paying orders", never zero. */
  aov: number | null;
  /** Settled orders in the period, including zero-value ones (the order count). */
  orders: number;
  /** Zero-value orders: ex-tax net value (subtotal − discount) is zero. Excluded from AOV. */
  zeroValueOrders: number;
  /** Orders used in the AOV denominator. */
  payingOrders: number;
  /** Numerator: Σ (subtotal − discount) over paying orders, to 2 dp. */
  numerator: number;
};

export function averageOrderValue(orders: AovOrder[]): AovResult {
  let numerator = D(0);
  let zeroValueOrders = 0;
  let payingOrders = 0;
  for (const o of orders) {
    const net = D(o.subtotal).minus(D(o.discount));
    if (net.isZero()) {
      zeroValueOrders++;
      continue;
    }
    numerator = numerator.plus(net);
    payingOrders++;
  }
  const n = money(numerator);
  return {
    aov: payingOrders ? money(n.div(payingOrders)).toNumber() : null,
    orders: orders.length,
    zeroValueOrders,
    payingOrders,
    numerator: n.toNumber(),
  };
}

// ---------------------------------------------------------------------------
// Coverage (H2)
// ---------------------------------------------------------------------------

/**
 * Coverage percentage on the unrounded value. Returns null when net sales is
 * zero or below: coverage is not calculated (H2 reads "No sales", CF-2).
 */
export function coverageRatio(coveredValue: Prisma.Decimal.Value, netSales: Prisma.Decimal.Value): number | null {
  const net = D(netSales);
  if (net.lte(0)) return null;
  return D(coveredValue).div(net).times(100).toNumber();
}

/** Classify an UNROUNDED coverage percentage (SD-58). */
export function classifyCoverage(coveragePct: number | null): CoverageState {
  if (coveragePct === null) return "NO_SALES";
  if (coveragePct >= COVERAGE_COMPLETE_MIN) return "COMPLETE";
  if (coveragePct >= COVERAGE_PARTIAL_MIN) return "PARTIAL";
  return "INCOMPLETE";
}

/** Display rounding only: one decimal place (SD-58). Never used for classification. */
export function displayPct(pct: number | null): number | null {
  if (pct === null) return null;
  return D(pct).toDecimalPlaces(1, Prisma.Decimal.ROUND_HALF_UP).toNumber();
}

// ---------------------------------------------------------------------------
// Same-weekday comparison and trailing average (H1)
// ---------------------------------------------------------------------------

export type ComparisonResult =
  | { state: "OK"; changePct: number; comparison: number }
  | { state: "NOT_CLOSED" | "NO_COMPARABLE_DAY" };

/**
 * Change against the same weekday last week. A comparison day that is not
 * closed, or whose net sales is zero, is "No comparable day", never a 100% change.
 */
export function sameWeekdayChange(today: Prisma.Decimal.Value, comparison: { netSales: Prisma.Decimal.Value; closed: boolean } | null): ComparisonResult {
  if (!comparison || !comparison.closed) return { state: "NOT_CLOSED" };
  const base = D(comparison.netSales);
  if (base.lte(0)) return { state: "NO_COMPARABLE_DAY" };
  const change = D(today).minus(base).div(base).times(100);
  return { state: "OK", changePct: money(change).toNumber(), comparison: money(base).toNumber() };
}

export type PastDay = {
  date: string;
  netSales: Prisma.Decimal.Value;
  /** A current day close with status CLOSED. */
  closed: boolean;
  /** Known incomplete data for the day. Such a day is never treated as zero. */
  incompleteData?: boolean;
  /** Zero-sales day with no recorded closure: excluded before the calendar exists (SD-10 stage one). */
  zeroSales?: boolean;
  /** Planned closure from the operating calendar: excluded. */
  plannedClosure?: boolean;
};

export type TrailingResult =
  | { state: "OK"; average: number; sample: number; eligible: number; excluded: { date: string; reason: string }[] }
  | { state: "INSUFFICIENT_DATA"; eligible: number; excluded: { date: string; reason: string }[] };

/**
 * Average of the same weekday over the previous four weeks. Only closed days
 * with known data are eligible. Zero-sales days are excluded with a reason
 * (stage one of SD-10). Fewer than three eligible days is "Insufficient data".
 */
export function trailingWeekdayAverage(days: PastDay[]): TrailingResult {
  const eligible: Dec[] = [];
  const excluded: { date: string; reason: string }[] = [];
  for (const d of days) {
    // A planned closure (operating calendar, Slice 1B) is named first: such a day is usually never closed on the money
    // desk, and "Not closed" would hide the real reason.
    if (d.plannedClosure) excluded.push({ date: d.date, reason: "Planned closure" });
    else if (!d.closed) excluded.push({ date: d.date, reason: "Not closed" });
    else if (d.incompleteData) excluded.push({ date: d.date, reason: "Incomplete data" });
    else if (d.zeroSales || D(d.netSales).isZero()) excluded.push({ date: d.date, reason: "No sales, not counted" });
    else eligible.push(D(d.netSales));
  }
  if (eligible.length < TRAILING_MIN_ELIGIBLE_DAYS) return { state: "INSUFFICIENT_DATA", eligible: eligible.length, excluded };
  const sum = eligible.reduce((a, b) => a.plus(b), D(0));
  return { state: "OK", average: money(sum.div(eligible.length)).toNumber(), sample: eligible.length, eligible: eligible.length, excluded };
}

// ---------------------------------------------------------------------------
// H3 collected against billed
// ---------------------------------------------------------------------------

export type PaymentRecordStatus = "SUCCESS" | "PARTIAL" | "REFUNDED" | "FAILED" | "PENDING";

export type H3Order = {
  id: string;
  /** Eligible for the comparison: not aggregator-channel, not manual, not zero-due. */
  eligible: boolean;
  /** Order total before refunds, tax included. */
  total: Prisma.Decimal.Value;
  /** Payment rows on this order (any status). */
  payments: { status: PaymentRecordStatus | string; amount: Prisma.Decimal.Value }[];
};

export type H3Refund = { orderId: string; amount: Prisma.Decimal.Value };

export type H3Result =
  | {
      state: "COMPLETE";
      billed: number;
      collected: number;
      refunded: number;
      netCollected: number;
      gap: number;
      incompleteOrders: 0;
    }
  | {
      state: "INCOMPLETE";
      /** Count of eligible positive-due orders with no payment record. The gap is withheld. */
      incompleteOrders: number;
    };

/**
 * H3 for the included orders. Billed = Σ (total − refunds on the order) for
 * eligible orders; collected = Σ payment amounts with status SUCCESS, PARTIAL
 * or REFUNDED; refunded = refunds on eligible orders only.
 *
 * Refunds on excluded orders never enter billed or refunded (SD-61): the
 * caller passes only refunds that belong to eligible orders, and refunds on
 * excluded orders are dropped here by orderId.
 */
export function collectedAgainstBilled(orders: H3Order[], refunds: H3Refund[]): H3Result {
  const eligibleIds = new Set(orders.filter((o) => o.eligible).map((o) => o.id));
  const COLLECTED = new Set(["SUCCESS", "PARTIAL", "REFUNDED"]);
  let billed = D(0);
  let collected = D(0);
  let incomplete = 0;

  for (const o of orders) {
    if (!o.eligible) continue;
    const total = D(o.total);
    const hasRecord = o.payments.some((p) => COLLECTED.has(p.status));
    if (total.gt(0) && !hasRecord) incomplete++;
    billed = billed.plus(total);
    for (const p of o.payments) if (COLLECTED.has(p.status)) collected = collected.plus(D(p.amount));
  }

  if (incomplete > 0) return { state: "INCOMPLETE", incompleteOrders: incomplete };

  let refunded = D(0);
  for (const r of refunds) if (eligibleIds.has(r.orderId)) refunded = refunded.plus(D(r.amount));
  // Billed follows the order's business day net of refunds dated in the window (SD-1, section 5).
  const billedNet = billed.minus(refunded);
  const netCollected = collected.minus(refunded);
  return {
    state: "COMPLETE",
    billed: money(billedNet).toNumber(),
    collected: money(collected).toNumber(),
    refunded: money(refunded).toNumber(),
    netCollected: money(netCollected).toNumber(),
    gap: money(netCollected.minus(billedNet)).toNumber(),
    incompleteOrders: 0,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Slice 1C (daily sales targets, approved engineering proposal 2026-11-22): today's net sales against the target.

export type TargetSource = "DATE" | "WEEKDAY";

/**
 * Where today should be by now to reach the day's target (the approved proposal: "against the target to the same time
 * of day while the day is open"). FINAL once the day is closed (the whole target applies). INSUFFICIENT_DATA when
 * fewer than TRAILING_MIN_ELIGIBLE_DAYS earlier same weekdays can be used: then no expected figure is shown.
 */
export type TargetPace =
  | { state: "FINAL" }
  | { state: "INSUFFICIENT_DATA"; eligible: number }
  | { state: "OK"; expectedByNow: number; dayShare: number; sample: number; ahead: number };

export type TargetProgress =
  | { state: "NONE" }
  | { state: "SET"; source: TargetSource; target: number; achieved: number; pct: number; displayPct: number; remaining: number; met: boolean; pace: TargetPace };

/** An earlier same weekday: its net sales up to the same time of day as now, and over the whole day. */
export type PaceDay = { sameTime: Decimalish; fullDay: Decimalish; closed: boolean; plannedClosure?: boolean };

/**
 * The share of a whole day's sales that earlier same weekdays had made by this time of day, from real closed days
 * only (the 4-week average's rules: closed, not a planned closure, with sales). Sum of same-time sales over sum of
 * full-day sales, kept within 0..1 (a late refund can push one day's same-time figure above its full day).
 */
export function targetPace(target: Decimalish, achieved: Decimalish, days: PaceDay[] | null): TargetPace {
  if (days === null) return { state: "FINAL" };
  const used = days.filter((d) => d.closed && !d.plannedClosure && D(d.fullDay).gt(0));
  if (used.length < TRAILING_MIN_ELIGIBLE_DAYS) return { state: "INSUFFICIENT_DATA", eligible: used.length };
  const same = used.reduce((a, d) => a.plus(D(d.sameTime)), D(0));
  const full = used.reduce((a, d) => a.plus(D(d.fullDay)), D(0));
  const share = Prisma.Decimal.min(1, Prisma.Decimal.max(0, same.div(full)));
  const expected = money(D(target).times(share));
  return { state: "OK", expectedByNow: expected.toNumber(), dayShare: share.toDecimalPlaces(4).toNumber(), sample: used.length, ahead: money(D(achieved)).minus(expected).toNumber() };
}

/** Weekday of a business date "YYYY-MM-DD" (Sunday = 0), independent of the server's time zone. */
export const weekdayOf = (date: string): number => new Date(`${date}T00:00:00.000Z`).getUTCDay();

/**
 * Today's net sales against the day's target. A date override wins over the weekday target; no positive target means
 * NONE (nothing is shown, no figure is invented). `paceDays` = earlier same weekdays while today is open, null once
 * today is closed (see targetPace).
 */
export function targetProgress(netSales: Decimalish, target: { amount: Decimalish; source: TargetSource } | null, paceDays: PaceDay[] | null = null): TargetProgress {
  if (!target || D(target.amount).lte(0)) return { state: "NONE" };
  const t = money(target.amount);
  const a = money(netSales);
  const pct = a.div(t).times(100).toNumber();
  const remaining = t.minus(a);
  return {
    state: "SET", source: target.source, target: t.toNumber(), achieved: a.toNumber(), pct, displayPct: displayPct(pct)!,
    remaining: remaining.gt(0) ? remaining.toNumber() : 0, met: a.gte(t), pace: targetPace(t, a, paceDays),
  };
}
