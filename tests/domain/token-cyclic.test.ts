/**
 * Cyclic customer tokens, the pure rule (domain/token.ts pickCyclicToken; ORDER_TOKEN_NUMBERING_SPECIFICATION.md §8):
 * the cursor moves forward through the configured range and wraps; numbers held by live orders are skipped; a number
 * released early is NOT reissued before the cursor comes round to it; a full range yields null (never a duplicate,
 * never a number outside the range).
 */
import { describe, it, expect } from "vitest";
import { cyclicCursor, pickCyclicToken, tokenRangeProblem, TOKEN_RANGE_PRESETS, DEFAULT_TOKEN_RANGE } from "@/domain/token";

/** Issue `n` tokens in a row from an empty range, returning [tokens, last issued, held set]. */
function issue(range: { min: number; max: number }, n: number, start: { last?: number | null; held?: Set<number> } = {}) {
  const held = start.held ?? new Set<number>();
  let last = start.last ?? null;
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const t = pickCyclicToken(range, last, held);
    if (t == null) break;
    out.push(t);
    held.add(t);
    last = t;
  }
  return { out, last, held };
}

describe("ranges", () => {
  for (const r of [{ min: 1, max: 20 }, { min: 1, max: 30 }, { min: 1, max: 50 }, { min: 100, max: 104 }]) {
    it(`${r.min}–${r.max}: issues every number once in order, then the range is full`, () => {
      const size = r.max - r.min + 1;
      const { out, last, held } = issue(r, size + 5);
      expect(out).toEqual(Array.from({ length: size }, (_, i) => r.min + i));
      expect(pickCyclicToken(r, last, held)).toBeNull();
    });
  }

  it("presets are 1–20, 1–30, 1–50; the default is 1–30 (not hard-coded in the engine)", () => {
    expect(TOKEN_RANGE_PRESETS).toEqual([{ min: 1, max: 20 }, { min: 1, max: 30 }, { min: 1, max: 50 }]);
    expect(DEFAULT_TOKEN_RANGE).toEqual({ min: 1, max: 30 });
    expect(pickCyclicToken({ min: 1, max: 7 }, 7, new Set())).toBe(1);
  });

  it("validation: whole numbers, 1 ≤ min < max ≤ 999", () => {
    expect(tokenRangeProblem(1, 30)).toBeNull();
    expect(tokenRangeProblem(5, 999)).toBeNull();
    expect(tokenRangeProblem(0, 30)).toMatch(/1 or more/);
    expect(tokenRangeProblem(1, 1000)).toMatch(/999/);
    expect(tokenRangeProblem(30, 30)).toMatch(/greater/);
    expect(tokenRangeProblem(30, 10)).toMatch(/greater/);
    expect(tokenRangeProblem(1.5, 30)).toMatch(/whole/);
    expect(tokenRangeProblem(Number.NaN, 30)).toMatch(/whole/);
  });
});

describe("cursor", () => {
  const r = { min: 1, max: 5 };

  it("early release does not reset the cursor: 1, 2, 3 issued, 1 released → next is 4 (not 1)", () => {
    const { last, held } = issue(r, 3);
    held.delete(1);
    expect(pickCyclicToken(r, last, held)).toBe(4);
  });

  it("the specification example: A1 B2 C3, A done, D4 E5, then F wraps to 1", () => {
    const held = new Set<number>();
    let last: number | null = null;
    const take = () => {
      const t = pickCyclicToken(r, last, held)!;
      held.add(t);
      last = t;
      return t;
    };
    expect([take(), take(), take()]).toEqual([1, 2, 3]);
    held.delete(1); // order A delivered
    expect(take()).toBe(4);
    expect(take()).toBe(5);
    expect(cyclicCursor(r, last)).toBe(1);
    expect(take()).toBe(1);
    expect(cyclicCursor(r, last)).toBe(2);
  });

  it("wraparound: 1–5 all issued, 1 released → the next is 1", () => {
    const { last, held } = issue(r, 5);
    held.delete(1);
    expect(pickCyclicToken(r, last, held)).toBe(1);
  });

  it("occupied number at the wrap is skipped: 1 still held, 2 released → the next is 2", () => {
    const { last, held } = issue(r, 5);
    held.delete(2);
    expect(pickCyclicToken(r, last, held)).toBe(2);
  });

  it("exhaustion: every number held → null, never a duplicate or a number outside the range", () => {
    const { last, held } = issue(r, 5);
    expect(pickCyclicToken(r, last, held)).toBeNull();
    expect(pickCyclicToken(r, null, held)).toBeNull();
  });

  it("a cursor outside the range (the range shrank) starts the loop at min; numbers held outside are irrelevant", () => {
    expect(cyclicCursor({ min: 1, max: 20 }, 25)).toBe(1);
    expect(cyclicCursor({ min: 10, max: 20 }, 3)).toBe(10);
    expect(pickCyclicToken({ min: 1, max: 20 }, 25, new Set([25, 1]))).toBe(2);
    expect(cyclicCursor({ min: 1, max: 20 }, null)).toBe(1);
    expect(cyclicCursor({ min: 1, max: 20 }, 0)).toBe(1);
  });

  it("a long run never issues a held number and visits numbers in loop order", () => {
    const range = { min: 1, max: 30 };
    const held = new Set<number>();
    let last: number | null = null;
    const live: number[] = [];
    for (let i = 0; i < 500; i++) {
      const t = pickCyclicToken(range, last, held);
      expect(t).not.toBeNull();
      expect(held.has(t!)).toBe(false);
      if (last != null) {
        // The next issued number is the first free one at or after the cursor, in loop order.
        let n = cyclicCursor(range, last);
        while (held.has(n)) n = n >= range.max ? range.min : n + 1;
        expect(t).toBe(n);
      }
      held.add(t!);
      live.push(t!);
      last = t;
      // Orders finish out of order: release a pseudo-random live one most of the time.
      if (live.length > 12 || i % 3 === 0) held.delete(live.splice((i * 7) % live.length, 1)[0]);
    }
  });
});
