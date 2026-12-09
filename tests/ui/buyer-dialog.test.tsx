// @vitest-environment jsdom
/** POS "GST bill": the cashier puts a company's GSTIN, name and address on the invoice before payment. */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BuyerDialog } from "@/features/pos/components/BuyerDialog";
import { installFetch, posts, renderAs, state, teardown } from "./harness";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }), usePathname: () => "/pos" }));
beforeEach(installFetch);
afterEach(teardown);

const order = { id: "o1", buyerGstin: null, buyerName: null, buyerAddress: null } as never;

describe("BuyerDialog", () => {
  it("saves the GSTIN (upper case), name and address through the buyer route, then refreshes", async () => {
    state.routes = { "POST /api/orders/o1/buyer": () => ({ id: "o1" }) };
    const changed = vi.fn(async () => undefined);
    renderAs(<BuyerDialog order={order} onClose={() => undefined} onChanged={changed} />, ["order.modify"]);
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    await userEvent.type(screen.getByLabelText(/Buyer GSTIN/), "37aaacb2230m1zv");
    await userEvent.type(screen.getByLabelText(/Company or buyer name/), "Acme Foods");
    await userEvent.type(screen.getByLabelText(/Address/), "12 Market Road");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(posts().find((p) => p.path === "/api/orders/o1/buyer")?.body).toEqual({ gstin: "37AAACB2230M1ZV", name: "Acme Foods", address: "12 Market Road" }));
    await waitFor(() => expect(changed).toHaveBeenCalled());
  });

  it("shows the server's message when the GSTIN is wrong", async () => {
    state.routes = { "POST /api/orders/o1/buyer": () => { throw Object.assign(new Error("Buyer GSTIN: check character does not match"), { status: 422 }); } };
    renderAs(<BuyerDialog order={order} onClose={() => undefined} onChanged={async () => undefined} />, ["order.modify"]);
    await userEvent.type(screen.getByLabelText(/Buyer GSTIN/), "29ABCDE1234F1Z5");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
  });
});
