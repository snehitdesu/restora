import { test, expect } from "@playwright/test";
import { statePath, apiData, apiCall, outletByCode, CENTRAL } from "./helpers";

/**
 * V6 increment 11: consumption variance and food-cost leakage driven on screen (until now analytics service tests only).
 * Setup (API, Owner): a material of this run received at ₹100/kg (10 kg) and 2 kg of it spilled (posted wastage);
 * nothing was sold, so nothing was expected.
 *   VARIANCE-001 the Consumption variance page lists the material with 2 kg wasted, 2 kg actual, 2 kg / ₹200.00
 *                variance and "no sales"; the Food cost leakage card and the totals show the server's figures
 */
test.use({ storageState: statePath("owner") });
const RUN = Date.now().toString(36).slice(-5).toUpperCase();
const NAME = `Mustard oil ${RUN}`;
type Report = { leakage: { wastage: number; leakage: number }; totals: { wastageCost: number; varianceCost: number } };
const rupees = (n: number) => `₹${n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

test("VARIANCE-001 wasted stock shows as unexplained variance and food-cost leakage", async ({ page }) => {
  const req = page.request;
  const outlet = await outletByCode(req, CENTRAL);
  const units = await apiData<Array<{ id: string; code: string }>>(req, "/api/master/units");
  const kg = (units.find((u) => u.code === "kg") ?? units[0]).id;
  const m = await apiCall<{ id: string }>(req, "POST", "/api/master/materials", { sku: `MOIL-${RUN}`, name: NAME, baseUnitId: kg });
  expect(m.status, JSON.stringify(m.body?.error)).toBe(200);
  const materialId = m.body!.data.id;
  const vendors = await apiData<{ items: Array<{ id: string; active: boolean }> }>(req, "/api/master/vendors?take=200");
  const grn = await apiCall<{ id: string }>(req, "POST", "/api/procurement/grns", { outletId: outlet.id, vendorId: vendors.items.find((v) => v.active)!.id, lines: [{ materialId, qty: 10, rate: 100 }] });
  expect(grn.status, JSON.stringify(grn.body?.error)).toBe(200);
  expect((await apiCall(req, "POST", `/api/procurement/grns/${grn.body!.data.id}/post`)).status).toBe(200);
  const w = await apiCall<{ id: string }>(req, "POST", "/api/inventory/wastage", { outletId: outlet.id, reason: "SPILLAGE", lines: [{ materialId, qty: 2 }] });
  expect(w.status, JSON.stringify(w.body?.error)).toBe(200);
  const posted = await apiCall(req, "POST", `/api/inventory/wastage/${w.body!.data.id}/post`);
  expect(posted.status, JSON.stringify(posted.body?.error)).toBe(200);

  await page.goto("/inventory/variance");
  await expect(page.getByRole("heading", { name: "Consumption variance" })).toBeVisible();
  const row = page.getByRole("table", { name: "Consumption variance by material" }).getByRole("row").filter({ hasText: NAME });
  await expect(row).toHaveCount(1);
  const cells = row.getByRole("cell");
  await expect(cells.nth(1)).toHaveText(/^0/); // expected
  await expect(cells.nth(2)).toHaveText("2 kg"); // wasted
  await expect(cells.nth(4)).toHaveText("2 kg"); // actual
  await expect(cells.nth(5)).toHaveText("2 kg"); // variance
  await expect(cells.nth(6)).toHaveText("₹200.00");
  await expect(cells.nth(7)).toHaveText("no sales");

  // The page's totals are the server's (same default period: this month to today).
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
  const r = await apiData<Report>(req, `/api/analytics/consumption-variance?outletId=${outlet.id}&from=${today.slice(0, 8)}01&to=${today}`);
  expect(r.totals.wastageCost).toBeGreaterThanOrEqual(200);
  const card = page.locator("dl").filter({ hasText: "Leakage gap" });
  await expect(card.locator("div").filter({ hasText: /^Wastage/ }).locator("dd")).toContainText(rupees(r.leakage.wastage));
  await expect(card.locator("div").filter({ hasText: /^Leakage gap/ }).locator("dd")).toContainText(rupees(r.leakage.leakage));
});
