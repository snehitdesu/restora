/**
 * Customer order tokens: the short number a guest is given ("Token 17") and the kitchen and counter call out.
 *
 *  - One series per outlet and business day, starting at 1 (services/counters.ts allocates; never reused, even when the
 *    order is cancelled).
 *  - The business day is the outlet's one business-day calendar (domain/time.ts, services/businessDay.ts), the same
 *    one finance, day close and reports use: with a 04:00 start an order at 01:30 after a late service belongs to the
 *    day before, both for its token and in the daily figures. Default: midnight.
 *  - The label is the outlet's optional prefix followed by the number ("T17", "A-5", or just "17"). It is stored on the
 *    order as issued, so changing the prefix later never changes a token already printed.
 *
 * Pure functions; no database.
 */
import { toBusinessDate, type DayZone } from "@/domain/time";

export const TOKEN_PREFIX_RE = /^[A-Za-z0-9-]{1,4}$/;

/** The business date a token issued at `at` is numbered in: exactly the outlet's business date of that instant. */
export function tokenBusinessDate(at: Date, zone: DayZone): string {
  return toBusinessDate(at, zone);
}

/** The printed label: prefix + number ("T17"); no prefix: the number alone. */
export function formatToken(prefix: string | null | undefined, n: number): string {
  if (!Number.isInteger(n) || n < 1) throw new RangeError(`Invalid token number ${n}`);
  const p = (prefix ?? "").trim();
  return `${p}${n}`;
}

/** "#K3F9QZ" -> "Token T17 · #K3F9QZ" once the order has a token; the reference alone before. */
export function withToken(ref: string, token: string | null | undefined): string {
  return token ? `Token ${token} · ${ref}` : ref;
}

/**
 * Does a search text look like a token ("17", "t17", "A-5")? Returns the number and, when given, the prefix, so search
 * can match the stored label exactly or the number alone.
 */
export function parseTokenQuery(q: string): { label: string; number: number } | null {
  const t = q.trim();
  const m = /^(?:token\s*)?([A-Za-z-]{0,4})(\d{1,5})$/i.exec(t);
  if (!m) return null;
  const n = Number(m[2]);
  if (!Number.isInteger(n) || n < 1) return null;
  return { label: `${m[1]}${n}`.toUpperCase(), number: n };
}

// ---------------------------------------------------------------- cyclic mode (§8 of the token specification)

/** How an outlet numbers its tokens: CYCLIC (default: a configured range in a loop) or DAILY (1, 2, 3 … per business day, never reused). */
export const TOKEN_MODES = ["DAILY", "CYCLIC"] as const;
export type TokenMode = (typeof TOKEN_MODES)[number];

/** Ranges an administrator picks with one tap; any other valid range can be typed in. */
export const TOKEN_RANGE_PRESETS: ReadonlyArray<{ min: number; max: number }> = [
  { min: 1, max: 20 },
  { min: 1, max: 30 },
  { min: 1, max: 50 },
];
/** The range every outlet starts with (cyclic is the default mode). */
export const DEFAULT_TOKEN_RANGE = { min: 1, max: 30 } as const;
/** Largest token number cyclic mode allows (three digits: what a counter can call out and a display can show). */
export const MAX_TOKEN_NUMBER = 999;

/** Why a range cannot be used, or null when it can: whole numbers, 1 ≤ min < max ≤ 999. */
export function tokenRangeProblem(min: number, max: number): string | null {
  if (!Number.isInteger(min) || !Number.isInteger(max)) return "The token range must be whole numbers";
  if (min < 1) return "The first token must be 1 or more";
  if (max > MAX_TOKEN_NUMBER) return `The last token can be at most ${MAX_TOKEN_NUMBER}`;
  if (max <= min) return "The last token must be greater than the first";
  return null;
}

/** The number the cursor points at: the one after the last token issued, wrapping at max; outside the range: min. */
export function cyclicCursor(range: { min: number; max: number }, last: number | null | undefined): number {
  if (last == null || !Number.isInteger(last) || last < range.min || last >= range.max) return range.min;
  return last + 1;
}

/**
 * The next cyclic token: scan forward from the cursor (the number after the last one issued), wrap at max, skip
 * numbers held by live orders. An early-released number is NOT taken before the cursor comes round to it. Returns
 * null when every number in the range is held (the caller refuses, never issues a duplicate or a number outside).
 */
export function pickCyclicToken(range: { min: number; max: number }, last: number | null | undefined, held: ReadonlySet<number>): number | null {
  const size = range.max - range.min + 1;
  let n = cyclicCursor(range, last);
  for (let i = 0; i < size; i++) {
    if (!held.has(n)) return n;
    n = n >= range.max ? range.min : n + 1;
  }
  return null;
}
