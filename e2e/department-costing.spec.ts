import { test, expect } from "@playwright/test";
import { statePath, apiData, outletByCode, money, CENTRAL } from "./helpers";

/**
 * V6 increment 11: department costing driven on screen (until now analytics API tests and a load-only sweep).
 *   DEPT-COST-001 the Owner's Department P&L for this month shows one row per department the server reports, with its
 *                 sales value, cost issued in and gross margin; the total row is the server's total; the Daily costing
 *                 view opens for the same period
 */
test.use({ storageState: statePath("owner") });
type Pnl = { rows: Array<{ department: string; sales: number; costIssuedIn: number; grossMargin: number }>; total: { sales: number } };

test("DEPT-COST-001 the department P&L on screen is the server's", async ({ page }) => {
  const outlet = await outletByCode(page.request, CENTRAL);
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
  const pnl = await apiData<Pnl>(page.request, `/api/analytics/department-pnl?outletId=${outlet.id}&from=${today.slice(0, 8)}01&to=${today}`);

  await page.goto("/analytics/departments");
  await expect(page.getByRole("heading", { name: "Department costing" })).toBeVisible();
  const table = page.getByRole("table", { name: "Department P&L" });
  await expect(table.getByRole("row").filter({ has: page.getByRole("cell") }).filter({ hasNotText: /^Total/ })).toHaveCount(pnl.rows.length);
  for (const r of pnl.rows) {
    const row = table.getByRole("row").filter({ hasText: r.department }).first();
    await expect(row.getByRole("cell").nth(1)).toHaveText(money(r.sales));
    await expect(row.getByRole("cell").nth(2)).toHaveText(money(r.costIssuedIn));
    await expect(row.getByRole("cell").nth(4)).toHaveText(money(r.grossMargin));
  }
  await expect(table.getByRole("row").filter({ hasText: /^Total/ })).toContainText(money(pnl.total.sales));

  await page.getByRole("tab", { name: "Daily costing" }).click();
  await expect(page.getByText("Something went wrong")).toHaveCount(0);
  await expect(page.locator("#filter-department")).toBeVisible();
});
