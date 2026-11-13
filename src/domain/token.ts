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
