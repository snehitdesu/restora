/**
 * Owner Dashboard Slices 1B / 1C: who can open Settings → Operating calendar and Settings → Sales targets, per real
 * role, at the selected outlet (the same nav rule that gated() applies to the page; the API enforces it separately).
 */
import { describe, expect, it } from "vitest";
import { navAllowed, navFor } from "@/lib/nav";
import { shellFor, type Persona } from "./harness";

const allowed = (persona: Persona, path: string) => navAllowed(navFor(path)!, new Set(shellFor(persona).permissions));

const EXPECTED: Record<Persona, { closures: boolean; targets: boolean }> = {
  OWNER: { closures: true, targets: true },
  ADMIN: { closures: true, targets: true },
  AREA_MANAGER_ORG: { closures: true, targets: false },
  AREA_MANAGER_OUTLET: { closures: true, targets: false },
  MANAGER_ONE_OUTLET: { closures: true, targets: false },
  MANAGER_MULTI_OUTLET: { closures: true, targets: false },
  STORE: { closures: false, targets: false },
  KITCHEN: { closures: false, targets: false },
  CAPTAIN: { closures: false, targets: false },
  CASHIER: { closures: false, targets: false },
  ACCOUNTANT: { closures: false, targets: false },
};

describe("owner settings pages by role", () => {
  it("each page is owned by its own nav rule", () => {
    expect(navFor("/settings/closures")?.href).toBe("/settings/closures");
    expect(navFor("/settings/sales-targets")?.href).toBe("/settings/sales-targets");
  });

  it.each(Object.entries(EXPECTED) as [Persona, { closures: boolean; targets: boolean }][])("%s", (persona, want) => {
    expect({ closures: allowed(persona, "/settings/closures"), targets: allowed(persona, "/settings/sales-targets") }).toEqual(want);
  });
});
