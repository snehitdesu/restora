/** Must-do (engineering): one command for a database change: both migration histories and the pin. */
import { describe, it, expect } from "vitest";
import { stamp, validName } from "../../scripts/ops/new-migration.mjs";

describe("migration:new", () => {
  it("names folders by UTC time and accepts snake_case names only", () => {
    expect(stamp(new Date("2026-11-30T14:30:05Z"))).toBe("20261130143005");
    expect(validName("training_outlet")).toBe(true);
    for (const bad of ["", "Training", "a", "drop table", "x-y"]) expect(validName(bad)).toBe(false);
  });
});
