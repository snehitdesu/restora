// @vitest-environment jsdom
/**
 * OBS-V6-03 (Phase 2 WS-E2): the Reconciliation "Kind" filter listed "Daily payments" twice, because the filter's
 * "any" entry carried the same label as the PAYMENTS option and meant the same thing. Each kind is now listed once,
 * there is no "any" entry (a reconciliation always has a kind), and choosing a kind still drives the query.
 */
import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ReconciliationScreen } from "@/features/backoffice/finance";
import { SelectFilter } from "@/components/ui/Filters";
import { state, installFetch, teardown, renderAs, gets } from "./harness";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }), usePathname: () => "/finance/reconciliation" }));
beforeEach(installFetch);
afterEach(teardown);

const routes = () => ({
  "GET /api/finance/reconciliations/one": () => null,
  "GET /api/finance/reconciliations": () => ({ items: [], nextCursor: null }),
});

const kindOptions = () => within(screen.getByLabelText("Kind")).getAllByRole("option") as HTMLOptionElement[];

describe("Reconciliation Kind filter (OBS-V6-03)", () => {
  it("lists every kind exactly once, with no blank 'any' entry, and starts on Daily payments", async () => {
    state.routes = routes();
    renderAs(<ReconciliationScreen />, ["finance.view"], { reenabled: ["aggregators", "onlinePayments"] });
    await screen.findByText(/No payments reconciliation for/);
    const options = kindOptions();
    expect(options.map((o) => o.textContent)).toEqual(["Daily payments", "POS sales", "Payment gateway", "Vendor payments"]);
    expect(options.map((o) => o.value)).toEqual(["PAYMENTS", "POS", "GATEWAY", "VENDOR"]);
    expect(screen.getAllByRole("option", { name: "Daily payments" })).toHaveLength(1);
    expect((screen.getByLabelText("Kind") as HTMLSelectElement).value).toBe("PAYMENTS");
  });

  it("with the optional features off, the remaining kinds are still listed once each", async () => {
    state.routes = routes();
    renderAs(<ReconciliationScreen />, ["finance.view"]);
    await screen.findByText(/No payments reconciliation for/);
    const labels = kindOptions().map((o) => o.textContent);
    expect(new Set(labels).size).toBe(labels.length);
    expect(labels[0]).toBe("Daily payments");
    expect(labels).toContain("Vendor payments");
    expect(kindOptions().some((o) => o.value === "")).toBe(false);
  });

  it("choosing a kind queries that kind", async () => {
    state.routes = routes();
    renderAs(<ReconciliationScreen />, ["finance.view"]);
    await screen.findByText(/No payments reconciliation for/);
    await userEvent.selectOptions(screen.getByLabelText("Kind"), "VENDOR");
    await screen.findByText(/No vendor reconciliation for/);
    await waitFor(() => expect(gets("/api/finance/reconciliations/one").some((c) => c.query.get("kind") === "VENDOR")).toBe(true));
    expect((screen.getByLabelText("Kind") as HTMLSelectElement).value).toBe("VENDOR");
  });
});

describe("SelectFilter anyLabel", () => {
  it("keeps the 'any' entry by default and for a custom label, and omits it only for null", () => {
    const opts = [{ value: "A", label: "Alpha" }];
    const { unmount } = render(<SelectFilter label="Pick" value="" onChange={() => undefined} options={opts} />);
    expect(screen.getAllByRole("option").map((o) => [o.getAttribute("value"), o.textContent])).toEqual([["", "All"], ["A", "Alpha"]]);
    unmount();
    const second = render(<SelectFilter label="Pick" value="" onChange={() => undefined} options={opts} anyLabel="Anyone" />);
    expect(screen.getAllByRole("option")[0]).toHaveTextContent("Anyone");
    second.unmount();
    render(<SelectFilter label="Pick" value="A" onChange={() => undefined} options={opts} anyLabel={null} />);
    expect(screen.getAllByRole("option").map((o) => o.getAttribute("value"))).toEqual(["A"]);
  });
});
