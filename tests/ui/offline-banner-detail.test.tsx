// @vitest-environment jsdom
/**
 * UX plan §3.1: while a counter bills offline, the banner says how many bills wait to be sent and when offline billing
 * stops (the end of the business day), in words, and turns urgent in the last hour.
 */
import "@testing-library/jest-dom/vitest";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { OfflineBillingBanner } from "@/components/layout/OfflineBillingBanner";
import { state, installFetch, teardown } from "./harness";

beforeEach(installFetch);
afterEach(teardown);
const NOW = Date.parse("2026-12-09T15:00:00Z");

describe("offline billing banner details", () => {
  it("counts the waiting bills and says when offline billing stops", async () => {
    state.routes = { "GET /api/orders/offline-counter": () => ({ offline: true, pending: 3, dayEndsAt: new Date(NOW + 3 * 3600_000).toISOString() }) };
    render(<OfflineBillingBanner active outletId="out-a" now={NOW} />);
    const detail = await screen.findByTestId("offline-detail");
    expect(detail).toHaveTextContent(/^3 bills waiting to be sent · offline billing stops at /);
    expect(detail).not.toHaveTextContent("soon");
    expect(screen.getByRole("status")).toHaveAttribute("data-urgent", "false");
    expect(state.calls.find((c) => c.path === "/api/orders/offline-counter")!.query.get("outletId")).toBe("out-a");
  });

  it("turns urgent in the last hour before the day ends", async () => {
    state.routes = { "GET /api/orders/offline-counter": () => ({ offline: true, pending: 1, dayEndsAt: new Date(NOW + 30 * 60_000).toISOString() }) };
    render(<OfflineBillingBanner active outletId="out-a" now={NOW} />);
    expect(await screen.findByTestId("offline-detail")).toHaveTextContent(/1 bill waiting to be sent · offline billing stops at .*: reconnect or close the day soon/);
    expect(screen.getByRole("status")).toHaveAttribute("data-urgent", "true");
  });

  it("asks nothing when the counter is online or no outlet is chosen", () => {
    const { container } = render(<OfflineBillingBanner active={false} outletId="out-a" />);
    expect(container).toBeEmptyDOMElement();
    render(<OfflineBillingBanner active outletId={null} />);
    expect(state.calls).toHaveLength(0);
  });
});
