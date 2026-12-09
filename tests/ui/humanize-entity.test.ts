import { describe, expect, it } from "vitest";
import { humanizeEntity } from "@/lib/format";

describe("humanizeEntity", () => {
  it("turns a record type into words", () => {
    expect(humanizeEntity("OrderItem")).toBe("Order item");
    expect(humanizeEntity("StockCount")).toBe("Stock count");
    expect(humanizeEntity("Outlet")).toBe("Outlet");
    expect(humanizeEntity("PURCHASE_ORDER")).toBe("Purchase order");
    expect(humanizeEntity(null)).toBe("—");
  });
});
