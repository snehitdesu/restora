/**
 * Counter auto-lock rule (pure). An enrolled counter with an auto-lock time (Organization.autoLockMinutes) locks once
 * nobody has tapped or typed for that long, but never while a bill is being entered or paid: the POS cart is a draft in
 * the browser until it is sent or held, so locking then would throw it away. The idle count restarts when the bill is
 * done, so the counter never locks the moment a long payment finishes.
 */
export type AutoLockState = {
  /** Minutes without input before locking; null = never. */
  minutes: number | null;
  /** Last tap / key / scroll, or the moment the bill finished (ms since epoch). */
  lastInputAt: number;
  /** A bill is being entered or paid. */
  busy: boolean;
};

export function autoLockDue(s: AutoLockState, now: number): boolean {
  if (s.minutes === null || s.minutes <= 0 || s.busy) return false;
  return now - s.lastInputAt >= s.minutes * 60_000;
}

/** How often the counter checks (ms): often enough to lock within a few seconds of the limit. */
export const AUTO_LOCK_CHECK_MS = 5_000;
