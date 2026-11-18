/** Floor-plan tile colour (Owner spec): green available, amber occupied (timer + bill), red bill printed. */
import { describe, expect, it } from "vitest";
import { TableStatus } from "@/constants/enums";
import { TABLE_BAND_LABEL, tableActivity, tableBand } from "@/features/backoffice/tableBand";

describe("tableBand", () => {
  it("free tables are green", () => {
    expect(tableBand("AVAILABLE")).toBe("available");
  });
  it("every eating stage is amber, including a guest who asked for the bill that is not printed yet", () => {
    for (const s of ["OCCUPIED", "ORDERING", "PREPARING", "READY", "BILL_REQUESTED"]) expect(tableBand(s), s).toBe("occupied");
  });
  it("a printed bill is red", () => {
    expect(tableBand("BILLED")).toBe("billed");
  });
  it("reserved and cleaning tables are neither free nor eating", () => {
    expect(tableBand("RESERVED")).toBe("reserved");
    expect(tableBand("CLEANING")).toBe("cleaning");
  });
  it("covers every table status the server can send, and an unknown one is treated as occupied (never as free)", () => {
    for (const s of TableStatus.values) expect(TABLE_BAND_LABEL[tableBand(s)], s).toBeTruthy();
    expect(tableBand("SOMETHING_NEW")).toBe("occupied");
  });
});

describe("tableActivity", () => {
  it("adds the running bills and starts the timer at the oldest order", () => {
    expect(
      tableActivity([
        { total: "420.50", createdAt: "2026-11-19T12:10:00Z" },
        { total: 100, createdAt: "2026-11-19T12:00:00Z" },
      ]),
    ).toEqual({ bill: 520.5, since: "2026-11-19T12:00:00Z" });
  });
  it("an empty table has no bill and no timer", () => {
    expect(tableActivity([])).toEqual({ bill: 0, since: null });
  });
});
