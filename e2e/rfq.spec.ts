/**
 * Requests for quotation, which the 2026-11-13 audit found built but never driven on screen:
 *
 *   RFQ-001 the Manager asks two approved suppliers to price rice, issues the request, records both quotations, sees the
 *           lowest landed cost marked (price + tax + freight, not price alone), awards it, raises the purchase order;
 *           the order is a DRAFT for the awarded supplier at the quoted price and quantity, raising again creates
 *           nothing new, a Cashier cannot read requests at all, and the request persists after a reload.
 *
 * Synthetic seed data only. Effects are read back through the real API.
 */
import { test, expect, type Page } from "@playwright/test";
import { statePath, materialByName, apiData, apiCall } from "./helpers";

test.use({ storageState: statePath("manager") });
const RUN = Date.now().toString(36);
const statusBadge = (page: Page, status: string) => page.getByRole("heading", { level: 1 }).locator("..").getByText(status, { exact: true });

type RfqView = { id: string; status: string; quotes: Array<{ vendorId: string }>; awards: Array<{ vendorId: string; qty: string | number }>; purchaseOrders: Array<{ id: string; number: string; vendorId: string; status: string; total: string | number }> };
type PoView = { id: string; status: string; vendorId: string; lines: Array<{ materialId: string; qty: string | number; rate: string | number }> };

test("RFQ-001 ask two suppliers, compare landed cost, award, raise the purchase order", async ({ page, browser }) => {
  const rice = await materialByName(page.request, "Basmati Rice");

  await page.goto("/procurement/rfqs");
  await page.getByRole("button", { name: "New request" }).click();
  const dlg = page.getByRole("dialog", { name: "New request for quotation" });
  await dlg.getByLabel("Title").fill(`E2E rice ${RUN}`);
  await dlg.getByLabel("Item 1", { exact: true }).selectOption(rice.id);
  await dlg.getByLabel("Quantity 1", { exact: true }).fill("20");
  const suppliers = dlg.getByRole("group", { name: "Suppliers to ask" }).getByRole("checkbox");
  expect(await suppliers.count()).toBeGreaterThanOrEqual(2);
  const nameA = (await suppliers.nth(0).locator("..").innerText()).trim();
  const nameB = (await suppliers.nth(1).locator("..").innerText()).trim();
  await suppliers.nth(0).check();
  await suppliers.nth(1).check();
  await dlg.getByRole("button", { name: "Save draft" }).click();
  await expect(page).toHaveURL(/\/procurement\/rfqs\/[^/]+$/);
  const rfqId = page.url().split("/").pop()!;
  await expect(statusBadge(page, "Draft")).toBeVisible();

  await page.getByRole("button", { name: "Issue", exact: true }).click();
  await expect(statusBadge(page, "Issued")).toBeVisible();

  // Supplier A: cheaper price, but freight. Supplier B: dearer price, no freight. B's landed cost is lower.
  await page.getByRole("tab", { name: /Suppliers & quotes/ }).click();
  const quote = async (vendor: string, price: string, freight: string) => {
    await page.getByRole("table", { name: "Suppliers" }).getByRole("row").filter({ hasText: vendor }).getByRole("button", { name: "Record quote" }).click();
    const q = page.getByRole("dialog", { name: `Record quotation — ${vendor}` });
    await q.getByLabel("Their reference").fill(`Q-${vendor.slice(0, 3)}-${RUN}`);
    await q.getByLabel("Freight (₹)").fill(freight);
    await q.getByLabel(`Price Basmati Rice`).fill(price);
    await q.getByLabel(`Tax Basmati Rice`).fill("5");
    await q.getByRole("button", { name: "Save quotation" }).click();
    await expect(q).toBeHidden();
  };
  await quote(nameA, "88", "300");
  await quote(nameB, "95", "0");
  await expect(statusBadge(page, "Quoting")).toBeVisible();

  await page.getByRole("tab", { name: "Compare & award" }).click();
  const offers = page.getByRole("table", { name: "Offers for Basmati Rice" });
  // A: 20 x 88 = 1760 + 5% = 1848 + 300 freight = 2148. B: 20 x 95 = 1900 + 5% = 1995. B is the lowest landed.
  await expect(offers.getByRole("row").filter({ hasText: nameB })).toContainText("Lowest landed");
  await expect(offers.getByRole("row").filter({ hasText: nameA })).not.toContainText("Lowest landed");
  await page.getByLabel(`Award Basmati Rice to ${nameB}`).check();
  await page.getByRole("button", { name: "Award 1 offer" }).click();
  await expect(statusBadge(page, "Awarded")).toBeVisible();

  await page.getByRole("button", { name: "Raise purchase orders" }).click();
  const convert = page.getByRole("dialog", { name: "Raise purchase orders" });
  await expect(convert.getByRole("list", { name: "Purchase orders to raise" })).toContainText(nameB);
  await expect(convert.getByRole("list", { name: "Purchase orders to raise" })).not.toContainText(nameA);
  await convert.getByRole("button", { name: "Raise draft purchase orders" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Purchase orders:" })).toBeVisible();

  const rfq = await apiData<RfqView>(page.request, `/api/procurement/rfqs/${rfqId}`);
  expect(rfq.status).toBe("CLOSED");
  expect(rfq.quotes).toHaveLength(2);
  expect(rfq.purchaseOrders).toHaveLength(1);
  const po = await apiData<PoView>(page.request, `/api/procurement/purchase-orders/${rfq.purchaseOrders[0].id}`);
  expect(po.status).toBe("DRAFT");
  expect(po.vendorId).toBe(rfq.awards[0].vendorId);
  expect(po.lines).toHaveLength(1);
  expect(po.lines[0].materialId).toBe(rice.id);
  expect(Number(po.lines[0].qty)).toBeCloseTo(20, 5);
  expect(Number(po.lines[0].rate)).toBeCloseTo(95, 5);

  // Raising again creates no second order.
  await apiCall(page.request, "POST", `/api/procurement/rfqs/${rfqId}/purchase-orders`, {});
  expect((await apiData<RfqView>(page.request, `/api/procurement/rfqs/${rfqId}`)).purchaseOrders).toHaveLength(1);

  // Persisted: the request, its quotes and its order survive a reload.
  await page.reload();
  await expect(statusBadge(page, "Closed")).toBeVisible();
  await page.getByRole("link", { name: rfq.purchaseOrders[0].number }).click();
  await expect(page).toHaveURL(new RegExp(`/procurement/purchase-orders/${rfq.purchaseOrders[0].id}$`));

  // A cashier reaches no request for quotation.
  const cashier = await browser.newContext({ storageState: statePath("cashier") });
  const cp = await cashier.newPage();
  expect((await apiCall(cp.request, "GET", `/api/procurement/rfqs/${rfqId}`)).status).toBe(403);
  await cashier.close();
});
