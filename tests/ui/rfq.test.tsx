// @vitest-environment jsdom
/**
 * Requests for quotation in a DOM (API mocked): what each role can do, the bodies sent (Idempotency-Key, version, units,
 * award quantities), and that exporting never claims the request was shared.
 */
import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { RfqDetail, RfqList, type RfqDetailData } from "@/features/backoffice/rfq";
import { state, installFetch, teardown, renderAs, posts, setValue, OUT_A } from "./harness";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }), usePathname: () => "/procurement/rfqs" }));
beforeEach(installFetch);
afterEach(teardown);

const UPDATED = "2031-06-01T10:00:00.000Z";
const rfq = (o: Partial<RfqDetailData> = {}): RfqDetailData => ({
  id: "r1", number: "RFQ-0001-AB12", title: "Weekly", status: "QUOTING", source: "MANUAL", outletId: OUT_A, quoteDeadline: null, expectedDelivery: null, deliveryTerms: null,
  requirements: "Fresh, chilled", notes: null, cancelReason: null, updatedAt: UPDATED, issuedAt: UPDATED, awardedAt: null, closedAt: null, indent: null,
  lines: [{ id: "l1", materialId: "m1", materialName: "Chicken", sku: "CHK", qty: "10", unit: "kg", baseQty: "10", baseUnit: "kg", specification: null, unitId: null }],
  suppliers: [
    { id: "s1", vendorId: "v1", vendorName: "Meat Co", vendorStatus: "ACTIVE", status: "SHARED", sharedAt: UPDATED, sharedVia: "WHATSAPP_MANUAL", declinedReason: null, phone: "98", email: null },
    { id: "s2", vendorId: "v2", vendorName: "Farm Fresh", vendorStatus: "ACTIVE", status: "INVITED", sharedAt: null, sharedVia: null, declinedReason: null, phone: null, email: null },
  ],
  quotes: [{ id: "q1", vendorId: "v1", vendorName: "Meat Co", reference: "MC-9", validUntil: null, leadTimeDays: 2, freight: "0", discount: "0", revision: 1, lines: [{ id: "ql1", rfqLineId: "l1", qty: "10", unitId: null, unit: "kg", unitPrice: "200", taxPct: "5", discountPct: "0" }] }],
  awards: [], purchaseOrders: [], ...o,
});
const offer = (o: Record<string, unknown>) => ({ quoteLineId: "ql1", vendorId: "v1", vendorName: "Meat Co", vendorStatus: "ACTIVE", qty: 10, unit: "kg", baseQty: 10, unitPrice: 200, baseRate: 200, discountPct: 0, taxPct: 5, net: 2000, tax: 100, freightShare: 0, discountShare: 0, landedCost: 2100, landedPerBaseUnit: 210, leadTimeDays: 2, validUntil: null, expired: false, coversRequired: true, lowestLanded: true, awardable: true, notAwardableBecause: null, ...o });
const comparison = () => ({ rfq: { id: "r1", status: "QUOTING", updatedAt: UPDATED }, lines: [{ rfqLineId: "l1", materialName: "Chicken", required: 10, unit: "kg", requiredBase: 10, baseUnit: "kg", specification: null, awardedBase: 0, offers: [offer({}), offer({ quoteLineId: "ql2", vendorId: "v2", vendorName: "Farm Fresh", landedCost: 2050, landedPerBaseUnit: 205, lowestLanded: false, expired: true, awardable: false, notAwardableBecause: "Quotation expired" })] }] });
const conv = (o: Record<string, unknown>) => ({ vendorId: "v1", vendorName: "Meat Co", reference: "MC-9", quotedGoods: 2000, awardedGoods: 2000, partial: false, quoteFreight: 0, quoteDiscount: 0, basis: "NONE", freight: 0, discount: 0, needsDecision: false, ...o });
const routes = (o: Partial<RfqDetailData> = {}, extra: Record<string, (c: never) => unknown> = {}) => ({
  "GET /api/procurement/rfqs/r1": () => rfq(o), "GET /api/procurement/rfqs/r1/compare": () => comparison(), "GET /api/master/units": () => [{ id: "u-g", code: "g" }], ...extra,
});

describe("requests for quotation", () => {
  it("the list offers New request only to buyers", async () => {
    state.routes = { "GET /api/procurement/rfqs": () => ({ items: [{ id: "r1", number: "RFQ-0001", title: "Weekly", status: "QUOTING", source: "MANUAL", quoteDeadline: null, createdAt: UPDATED, _count: { lines: 3, suppliers: 2, quotes: 1 } }], nextCursor: null }) };
    renderAs(<RfqList />, ["purchase.view"]);
    expect(await screen.findByRole("link", { name: "RFQ-0001" })).toBeInTheDocument();
    expect(screen.getByText("3 · 2 · 1")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /New request/ })).not.toBeInTheDocument();
  });

  it("recording a quotation sends the supplier's unit and an Idempotency-Key; exporting never marks the request shared", async () => {
    state.routes = routes({}, { "POST /api/procurement/rfqs/r1/quotes": () => ({ quote: {}, replayed: false }), "GET /api/procurement/rfqs/r1/export": () => "csv" });
    renderAs(<RfqDetail id="r1" />, ["purchase.view", "purchase.create"]);
    await userEvent.click(await screen.findByRole("tab", { name: /Suppliers & quotes/ }));
    const table = await screen.findByRole("table", { name: "Suppliers" });
    const farm = within(table).getByText("Farm Fresh").closest("tr")!;
    await userEvent.click(within(farm).getByRole("button", { name: "Record quote" }));
    const dialog = await screen.findByRole("dialog", { name: /Record quotation — Farm Fresh/ });
    setValue(within(dialog).getByLabelText("Quoted quantity Chicken"), "10000");
    await userEvent.selectOptions(within(dialog).getByLabelText("Quoted unit Chicken"), "u-g");
    setValue(within(dialog).getByLabelText("Price Chicken"), "0.19");
    await userEvent.click(within(dialog).getByRole("button", { name: "Save quotation" }));
    await waitFor(() => expect(posts().some((c) => c.path === "/api/procurement/rfqs/r1/quotes")).toBe(true));
    const sent = posts().find((c) => c.path === "/api/procurement/rfqs/r1/quotes")!;
    expect(sent.headers["Idempotency-Key"]).toMatch(/rfq-quote/);
    expect(sent.body).toMatchObject({ vendorId: "v2", lines: [{ rfqLineId: "l1", qty: 10000, unitId: "u-g", unitPrice: 0.19, taxPct: 5 }] });
    expect(posts().some((c) => c.path.endsWith("/shared"))).toBe(false);
  });

  it("an approver awards from the comparison (expired offers cannot be ticked); the body carries the quantity and the version", async () => {
    state.routes = routes({}, { "POST /api/procurement/rfqs/r1/award": () => ({}) });
    renderAs(<RfqDetail id="r1" />, ["purchase.view", "purchase.create", "purchase.approve"]);
    await userEvent.click(await screen.findByRole("tab", { name: "Compare & award" }));
    const offers = await screen.findByRole("table", { name: "Offers for Chicken" });
    expect(within(offers).getByText("Lowest landed")).toBeInTheDocument();
    expect(within(offers).getByLabelText("Award Chicken to Farm Fresh")).toBeDisabled();
    await userEvent.click(within(offers).getByLabelText("Award Chicken to Meat Co"));
    setValue(within(offers).getByLabelText("Award quantity Chicken Meat Co"), "6");
    await userEvent.click(screen.getByRole("button", { name: "Award 1 offer" }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]).toMatchObject({ path: "/api/procurement/rfqs/r1/award", body: { awards: [{ quoteLineId: "ql1", qty: 6 }], allowExpired: false, allowOverRequest: false, expectedUpdatedAt: UPDATED } });
  });

  it("a buyer without purchase.approve sees the comparison but no award controls; an awarded request offers Raise purchase orders", async () => {
    state.routes = routes();
    const view = renderAs(<RfqDetail id="r1" />, ["purchase.view", "purchase.create"]);
    await userEvent.click(await screen.findByRole("tab", { name: "Compare & award" }));
    await screen.findByRole("table", { name: "Offers for Chicken" });
    expect(screen.queryByRole("button", { name: /^Award/ })).not.toBeInTheDocument();
    view.unmount();
    state.routes = routes({ status: "AWARDED" }, {
      "GET /api/procurement/rfqs/r1/conversion": () => ({ suppliers: [conv({})] }),
      "POST /api/procurement/rfqs/r1/purchase-orders": () => ({ purchaseOrders: [{ id: "p1", number: "PO-0009" }] }),
    });
    renderAs(<RfqDetail id="r1" />, ["purchase.view", "purchase.create"]);
    await userEvent.click(await screen.findByRole("button", { name: "Raise purchase orders" }));
    const dlg = await screen.findByRole("dialog", { name: "Raise purchase orders" });
    expect(await within(dlg).findByText(/the whole quotation/)).toBeInTheDocument();
    expect(posts()).toHaveLength(0); // nothing is raised before the buyer confirms
    await userEvent.click(within(dlg).getByRole("button", { name: "Raise draft purchase orders" }));
    await waitFor(() => expect(posts().some((c) => c.path === "/api/procurement/rfqs/r1/purchase-orders")).toBe(true));
    expect(posts().find((c) => c.path === "/api/procurement/rfqs/r1/purchase-orders")!.body).toEqual({});
    expect(screen.queryByRole("button", { name: "Cancel" })).not.toBeInTheDocument(); // after the award, cancelling is an approver's
  });

  it("a part award with quotation charges asks what to do with them and sends only the buyer's choice", async () => {
    state.routes = routes({ status: "AWARDED" }, {
      "GET /api/procurement/rfqs/r1/conversion": () => ({ suppliers: [conv({ quotedGoods: 4000, awardedGoods: 2000, partial: true, quoteFreight: 300, quoteDiscount: 100, basis: "UNRESOLVED", freight: null, discount: null, needsDecision: true })] }),
      "POST /api/procurement/rfqs/r1/purchase-orders": () => ({ purchaseOrders: [{ id: "p1", number: "PO-0009" }] }),
    });
    renderAs(<RfqDetail id="r1" />, ["purchase.view", "purchase.create"]);
    await userEvent.click(await screen.findByRole("button", { name: "Raise purchase orders" }));
    const dlg = await screen.findByRole("dialog", { name: "Raise purchase orders" });
    const select = await within(dlg).findByLabelText(/are for the whole quotation/);
    expect(select).toHaveValue("UNRESOLVED");
    expect(within(dlg).getByRole("option", { name: /Prorate by value: freight ₹150\.00, discount ₹50\.00/ })).toBeInTheDocument();
    await userEvent.selectOptions(select, "PRORATED");
    await userEvent.click(within(dlg).getByRole("button", { name: "Raise draft purchase orders" }));
    await waitFor(() => expect(posts().some((c) => c.path === "/api/procurement/rfqs/r1/purchase-orders")).toBe(true));
    expect(posts().find((c) => c.path === "/api/procurement/rfqs/r1/purchase-orders")!.body).toEqual({ charges: { v1: "PRORATED" } });
  });
});
