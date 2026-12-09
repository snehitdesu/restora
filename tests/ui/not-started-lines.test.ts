import { describe, expect, it } from "vitest";
import { notStartedLineIds } from "@/features/pos/components/CartPanel";
import type { OrderDTO } from "@/features/pos/types";

const order = (kots: Array<{ status: string; lines: string[] }>) =>
  ({ id: "o", items: [], kots: kots.map((k, i) => ({ id: `k${i}`, number: i + 1, status: k.status, items: k.lines.map((l) => ({ id: `${l}-${i}`, orderItemId: l })) })) }) as unknown as OrderDTO;

describe("notStartedLineIds", () => {
  it("includes a line only when every ticket it is on is New or Accepted", () => {
    const ids = notStartedLineIds(order([{ status: "NEW", lines: ["a", "b"] }, { status: "ACCEPTED", lines: ["c"] }, { status: "PREPARING", lines: ["d"] }, { status: "READY", lines: ["e"] }, { status: "CANCELLED", lines: ["f"] }]));
    expect([...ids].sort()).toEqual(["a", "b", "c"]);
  });

  it("leaves out a line that is also on a ticket the kitchen has started", () => {
    const ids = notStartedLineIds(order([{ status: "NEW", lines: ["x"] }, { status: "PREPARING", lines: ["x"] }]));
    expect(ids.has("x")).toBe(false);
  });

  it("is empty for no order or an order never sent", () => {
    expect(notStartedLineIds(null).size).toBe(0);
    expect(notStartedLineIds(order([])).size).toBe(0);
  });
});
