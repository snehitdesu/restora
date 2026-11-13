// @vitest-environment jsdom
/**
 * V6 increment 12 (B-17): a detail screen whose record is missing (404) shows "Not found", never "Something went
 * wrong", with the same words whatever the server said (a foreign id and a made-up id are indistinguishable), and no
 * retry button (retrying cannot make the record appear). Other errors keep their states.
 */
import "@testing-library/jest-dom/vitest";
import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { ErrorState, NOT_FOUND_MESSAGE } from "@/components/ui/States";
import { ApiError } from "@/lib/api/client";

afterEach(cleanup);

describe("ErrorState for a missing record (B-17)", () => {
  it("404: Not found, the fixed message, a way back, no retry", () => {
    render(<ErrorState error={new ApiError(404, "NotFoundError", "Transfer cm123 not found in organization X")} onRetry={() => undefined} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Not found");
    expect(screen.getByText(NOT_FOUND_MESSAGE)).toBeInTheDocument();
    expect(screen.queryByText(/Something went wrong/)).not.toBeInTheDocument();
    expect(screen.queryByText(/organization X/)).not.toBeInTheDocument(); // the server's wording is not shown
    expect(screen.queryByRole("button", { name: /Retry/ })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to dashboard" })).toHaveAttribute("href", "/dashboard");
  });

  it("two different 404 messages render identically", () => {
    const a = render(<ErrorState error={new ApiError(404, "NotFoundError", "Vendor not found")} />).container.innerHTML;
    cleanup();
    const b = render(<ErrorState error={new ApiError(404, "NotFoundError", "Record abc does not exist")} />).container.innerHTML;
    expect(a).toBe(b);
  });

  it("server errors and permission errors keep their own states", () => {
    render(<ErrorState error={new ApiError(500, "X", "boom")} onRetry={() => undefined} />);
    expect(screen.getByText("Something went wrong")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Retry/ })).toBeInTheDocument();
    cleanup();
    render(<ErrorState error={new ApiError(403, "ForbiddenError", "Missing permission")} />);
    expect(screen.getByText("Not allowed")).toBeInTheDocument();
  });
});
