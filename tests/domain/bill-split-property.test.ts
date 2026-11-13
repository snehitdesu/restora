/**
 * V6 increment 7: property tests for split-bill rounding (domain/billSplit.ts splitShare), with a fixed-seed generator
 * so a failure is reproducible (the seed and the case are in the assertion message).
 *
 * For random bills (₹0.01 to ₹1,00,000.00, any paisa), 2 to 12 people, and cash taken at the counter between shares
 * (which the share is computed from), every scenario must hold, in exact integer paisa:
 *  - the shares and the counter payments add up to the bill exactly: nothing is lost or collected twice;
 *  - no share is zero and no share exceeds what is still due when it is asked for;
 *  - every amount has at most two decimals;
 *  - without counter payments, every share is at least the even split rounded down to the paisa, and no two shares
 *    differ by as much as one paisa per person (each share is what is still due over the people still to pay, rounded
 *    down; the last payer makes up the difference).
 */
import { describe, it, expect } from "vitest";
import { splitShare, MAX_SPLIT_PARTS, MIN_SPLIT_PARTS } from "@/domain/billSplit";

/** mulberry32: small deterministic PRNG. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const paise = (s: string) => {
  expect(s, "two decimals").toMatch(/^\d+\.\d{2}$/);
  return Math.round(Number(s) * 100);
};
const rupees = (p: number) => (p / 100).toFixed(2);

describe("split-bill rounding properties (increment 7)", () => {
  it("2,000 random bills split evenly: exact sum, no zero share, every share fair to the paisa", () => {
    const next = rng(20261114);
    for (let n = 0; n < 2000; n++) {
      const total = 1 + Math.floor(next() * 10_000_000); // paise
      const parts = MIN_SPLIT_PARTS + Math.floor(next() * (MAX_SPLIT_PARTS - MIN_SPLIT_PARTS + 1));
      const label = `case ${n}: ₹${rupees(total)} / ${parts}`;
      let due = total;
      const shares: number[] = [];
      for (let i = 0; i < parts && due > 0; i++) {
        const s = splitShare(rupees(due), parts, i);
        const amount = paise(s.amount);
        expect(amount, label).toBeGreaterThan(0);
        expect(amount, label).toBeLessThanOrEqual(due);
        shares.push(amount);
        due -= amount;
      }
      expect(due, label).toBe(0);
      expect(shares.reduce((a, b) => a + b, 0), label).toBe(total);
      // Fair: every share is at least the even split rounded down, and no two differ by `parts` paise or more.
      if (shares.length === parts) {
        const floor = Math.floor(total / parts);
        for (const s of shares) expect(s, label).toBeGreaterThanOrEqual(floor);
        expect(Math.max(...shares) - Math.min(...shares), label).toBeLessThan(parts);
      }
    }
  });

  it("2,000 random bills with counter payments between shares: still exact, never more than is due", () => {
    const next = rng(77);
    for (let n = 0; n < 2000; n++) {
      const total = 1 + Math.floor(next() * 10_000_000);
      const parts = MIN_SPLIT_PARTS + Math.floor(next() * (MAX_SPLIT_PARTS - MIN_SPLIT_PARTS + 1));
      const label = `case ${n}: ₹${rupees(total)} / ${parts}`;
      let due = total;
      let collected = 0;
      let sharesPaid = 0;
      let steps = 0;
      while (due > 0 && steps++ < 200) {
        if (next() < 0.3) {
          // Cash at the counter: any amount up to what is due.
          const cash = 1 + Math.floor(next() * due);
          due -= cash;
          collected += cash;
          continue;
        }
        const s = splitShare(rupees(due), parts, sharesPaid);
        const amount = paise(s.amount);
        expect(amount, label).toBeGreaterThan(0);
        expect(amount, label).toBeLessThanOrEqual(due);
        if (s.last) expect(amount, label).toBe(due);
        due -= amount;
        collected += amount;
        sharesPaid++;
      }
      expect(due, label).toBe(0);
      expect(collected, label).toBe(total);
    }
  });

  it("the last payer, and every payer beyond the planned parts, pays exactly what is left", () => {
    const next = rng(5);
    for (let n = 0; n < 500; n++) {
      const due = 1 + Math.floor(next() * 1_000_000);
      const parts = MIN_SPLIT_PARTS + Math.floor(next() * (MAX_SPLIT_PARTS - MIN_SPLIT_PARTS + 1));
      for (const sharesPaid of [parts - 1, parts, parts + 3]) {
        const s = splitShare(rupees(due), parts, sharesPaid);
        expect(s.last).toBe(true);
        expect(paise(s.amount)).toBe(due);
      }
    }
  });
});
