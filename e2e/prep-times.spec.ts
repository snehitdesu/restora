import { test, expect } from "@playwright/test";
import { statePath, apiData, apiCall, outletByCode, CENTRAL } from "./helpers";

/**
 * V6 increment 11: dish prep times driven on screen (until now service and API tests only).
 * Setup (API): the Cashier sends a takeaway ticket with a dish named for this run; the Kitchen accepts it, starts it
 * and marks it ready (the real KOT lifecycle that stamps the times).
 *   PREP-001 the Owner's Dish prep times page counts the same tickets as the server, lists the run's dish with one
 *            ticket and marks it "too few tickets" (the KDS will not use it as an expectation yet)
 */
test.use({ storageState: statePath("owner") });
const RUN = Date.now().toString(36).slice(-5).toUpperCase();
const DISH = `Prep check ${RUN}`;
type Prep = { overall: { tickets: number }; minSamples: number; dishes: Array<{ name: string; tickets: number; reliable: boolean }> };

test("PREP-001 a ticket marked ready on the KDS shows up in dish prep times", async ({ page, browser }) => {
  const outlet = await outletByCode(page.request, CENTRAL);
  const cashier = await browser.newContext({ storageState: statePath("cashier") });
  const order = await apiCall<{ id: string }>(cashier.request, "POST", "/api/orders", { outletId: outlet.id, channel: "TAKEAWAY" });
  expect(order.body?.ok, JSON.stringify(order.body?.error)).toBe(true);
  const orderId = order.body!.data.id;
  expect((await apiCall(cashier.request, "POST", `/api/orders/${orderId}/items`, { name: DISH, qty: 1, unitPrice: 90 })).body?.ok).toBe(true);
  const sent = await apiCall(cashier.request, "POST", `/api/orders/${orderId}/submit`);
  expect(sent.status, JSON.stringify(sent.body?.error)).toBe(200);
  await cashier.close();

  const kitchen = await browser.newContext({ storageState: statePath("kitchen") });
  const kots = await apiData<Array<{ id: string; orderId: string; status: string }>>(kitchen.request, `/api/kitchen/kots?outletId=${outlet.id}`);
  const mine = kots.filter((k) => k.orderId === orderId);
  expect(mine.length).toBeGreaterThan(0);
  for (const k of mine) {
    for (const status of ["ACCEPTED", "PREPARING", "READY"]) {
      const r = await apiCall(kitchen.request, "POST", `/api/kitchen/kots/${k.id}/status`, { status });
      expect(r.status, `${status}: ${JSON.stringify(r.body?.error)}`).toBe(200);
    }
  }
  await kitchen.close();

  const api = await apiData<Prep>(page.request, `/api/kitchen/prep-times?outletId=${outlet.id}&days=30`);
  expect(api.dishes.find((d) => d.name === DISH)?.tickets).toBe(1);

  await page.goto("/analytics/prep-times");
  await expect(page.getByRole("heading", { name: "Dish prep times" })).toBeVisible();
  await expect(page.getByText("Tickets measured").locator("..")).toContainText(String(api.overall.tickets));
  const row = page.getByRole("table", { name: "Preparation time by dish" }).getByRole("row").filter({ hasText: DISH });
  await expect(row).toHaveCount(1);
  await expect(row.getByRole("cell").nth(1)).toHaveText("1");
  await expect(row).toContainText("too few tickets");
  await expect(row.getByRole("cell").nth(2)).toHaveText(/^\d+\.\d min$/);
});
