import { describe, expect, it } from "vitest";
import { addToOutbox, flushOutbox, readOutbox, removeFromOutbox, MAX_AGE_MS, MAX_ENTRIES, OUTBOX_STORAGE_KEY, type QueuedOrder } from "@/lib/orderOutbox";

const mem = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
};
const entry = (key: string, over: Partial<QueuedOrder> = {}) => ({ key, outletId: "o1", tableId: "t1", tableCode: "T1", orderId: null, covers: 2, lines: [{ menuItemId: "m1", qty: 1 }], ...over });

describe("captain order outbox", () => {
  it("saves an order and reads it back for that outlet only, oldest first", () => {
    const s = mem();
    expect(addToOutbox(entry("b"), s, 2000)).toBe(true);
    expect(addToOutbox(entry("a"), s, 1000)).toBe(true);
    expect(addToOutbox(entry("x", { outletId: "other" }), s, 1500)).toBe(true);
    expect(readOutbox("o1", s, 3000).map((e) => e.key)).toEqual(["a", "b"]);
  });

  it("does not save the same key twice", () => {
    const s = mem();
    addToOutbox(entry("a"), s, 1000);
    addToOutbox(entry("a"), s, 1100);
    expect(readOutbox("o1", s, 2000)).toHaveLength(1);
  });

  it("refuses to grow past the limit and drops entries older than 12 hours", () => {
    const s = mem();
    for (let i = 0; i < MAX_ENTRIES; i++) expect(addToOutbox(entry(`k${i}`), s, 1000)).toBe(true);
    expect(addToOutbox(entry("one-too-many"), s, 1000)).toBe(false);
    expect(readOutbox("o1", s, 1000 + MAX_AGE_MS + 1)).toHaveLength(0);
  });

  it("ignores damaged storage instead of crashing", () => {
    const s = mem();
    s.setItem(OUTBOX_STORAGE_KEY, "{not json");
    expect(readOutbox("o1", s)).toEqual([]);
    s.setItem(OUTBOX_STORAGE_KEY, JSON.stringify([{ key: 1 }, null, entry("ok", { lines: [] })]));
    expect(readOutbox("o1", s)).toEqual([]);
  });

  it("works with no storage at all", () => {
    expect(addToOutbox(entry("a"), null)).toBe(false);
    expect(readOutbox("o1", null)).toEqual([]);
  });

  it("sends oldest first, removes what was sent, and keeps the same key it was saved with", async () => {
    const s = mem();
    addToOutbox(entry("first"), s, 1000);
    addToOutbox(entry("second", { orderId: "ord9" }), s, 2000);
    const seen: Array<[string, string | null]> = [];
    const r = await flushOutbox("o1", async (e) => { seen.push([e.key, e.orderId]); return { kind: "ok" }; }, s, () => 3000);
    expect(r).toEqual({ sent: 2, refused: 0, stoppedOnNetwork: false });
    expect(seen).toEqual([["first", null], ["second", "ord9"]]);
    expect(readOutbox("o1", s, 3000)).toHaveLength(0);
  });

  it("stops at the first network failure and keeps everything not yet sent", async () => {
    const s = mem();
    for (const [k, t] of [["a", 1000], ["b", 2000], ["c", 3000]] as const) addToOutbox(entry(k), s, t);
    let calls = 0;
    const r = await flushOutbox("o1", async () => (++calls === 2 ? { kind: "network" } : { kind: "ok" }), s, () => 4000);
    expect(r).toEqual({ sent: 1, refused: 0, stoppedOnNetwork: true });
    expect(readOutbox("o1", s, 4000).map((e) => e.key)).toEqual(["b", "c"]);
  });

  it("marks a refused order as failed, never retries it, and carries on with the next", async () => {
    const s = mem();
    addToOutbox(entry("bad"), s, 1000);
    addToOutbox(entry("good"), s, 2000);
    const first = await flushOutbox("o1", async (e) => (e.key === "bad" ? { kind: "rejected", message: "Table is not available" } : { kind: "ok" }), s, () => 3000);
    expect(first).toEqual({ sent: 1, refused: 1, stoppedOnNetwork: false });
    const left = readOutbox("o1", s, 3000);
    expect(left).toHaveLength(1);
    expect(left[0]).toMatchObject({ key: "bad", error: "Table is not available" });
    let again = 0;
    await flushOutbox("o1", async () => { again++; return { kind: "ok" }; }, s, () => 4000);
    expect(again).toBe(0); // the refused order is not retried until the captain acts
    removeFromOutbox("bad", s, 4000);
    expect(readOutbox("o1", s, 4000)).toHaveLength(0);
  });
});
