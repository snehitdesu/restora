// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { OfflineBillingBanner } from "@/components/layout/OfflineBillingBanner";

describe("offline billing banner (rc.10)", () => {
  it("tells the cashier bills are kept on this counter, and what waits for the internet", () => {
    render(<OfflineBillingBanner active />);
    expect(screen.getByRole("status")).toHaveTextContent(/Bills are saved on this counter/);
    expect(screen.getByRole("status")).toHaveTextContent(/Refunds, reports, menu and settings come back online/);
  });
  it("is not shown anywhere else", () => {
    const { container } = render(<OfflineBillingBanner />);
    expect(container).toBeEmptyDOMElement();
  });
});
