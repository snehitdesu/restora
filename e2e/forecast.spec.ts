import { test, expect } from "@playwright/test";
import { statePath, apiCall, outletByCode, CENTRAL } from "./helpers";

/**
 * V6 increment 10: the demand forecast screen through the real UI (hosted build).
 *   FORECAST-001 the Manager opens it: it loads without an error, every line carries its confidence (or "Insufficient
 *                history") and an explanation, and the page says it is an estimate that orders nothing.
 *   FORECAST-002 the Cashier has no forecast screen and the API refuses (no inventory.view).
 */
test.describe("demand forecast (increment 10)", () => {
  test("FORECAST-001 every line explains itself; nothing is ordered from here", async ({ browser }) => {
    const ctx = await browser.newContext({ storageState: statePath("manager"), viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    await page.goto("/inventory/forecast");
    await expect(page.getByRole("heading", { name: "Demand forecast" })).toBeVisible();
    await expect(page.getByText("nothing is ordered from here")).toBeVisible();
    await expect(page.getByText("Something went wrong")).toHaveCount(0);
    const table = page.getByRole("table", { name: "Forecast", exact: true });
    const empty = page.getByText("No usage recorded in the last 8 weeks");
    await expect(table.or(empty)).toBeVisible();
    if (await table.isVisible()) {
      const rows = table.getByRole("row");
      const count = await rows.count();
      for (let i = 1; i < count; i++) {
        const text = await rows.nth(i).innerText();
        expect(text).toMatch(/high|medium|low|Insufficient history/);
        expect(text).toMatch(/About .* a day|day.? of usage recorded/);
      }
    }
    await expect(page.getByRole("table", { name: "Forecast accuracy" })).toBeVisible();
    await ctx.close();
  });

  test("FORECAST-002 the Cashier has no forecast", async ({ browser }) => {
    const ctx = await browser.newContext({ storageState: statePath("cashier"), viewport: { width: 1280, height: 900 } });
    const page = await ctx.newPage();
    await page.goto("/inventory/forecast");
    await expect(page.getByRole("heading", { name: "Not available" })).toBeVisible();
    // The cashier's own outlet: refused for the permission (an unknown outlet would be 404 before that).
    const outlet = await outletByCode(page.request, CENTRAL);
    expect((await apiCall(page.request, "GET", `/api/inventory/forecast?outletId=${outlet.id}`)).status).toBe(403);
    await ctx.close();
  });
});
