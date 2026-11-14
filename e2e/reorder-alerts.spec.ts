import { test, expect } from "@playwright/test";
import { statePath, apiData, apiCall, outletByCode, CENTRAL } from "./helpers";

/**
 * V6 increment 11: reorder suggestions and low-stock alerts driven on screen (until now API / service tests only).
 * A material created by this spec (reorder level 5, nothing on hand, no vendor) is the only thing it relies on.
 *   REORDER-001 "Check now" on the Alerts tab raises a low-stock alert for it; snoozing it shows until when
 *   REORDER-002 the Manager sees the material under "No eligible vendor" on the Reorder screen, raises a purchase
 *               request for it, and a DRAFT indent with that line exists (nothing is ordered automatically)
 */
test.use({ storageState: statePath("manager") });
const RUN = Date.now().toString(36).slice(-5).toUpperCase();
const NAME = `Saffron ${RUN}`;
let materialId = "";

test.describe.serial("reorder and low-stock alerts", () => {
  test.beforeAll(async ({ browser }) => {
    const owner = await browser.newContext({ storageState: statePath("owner") });
    const req = owner.request;
    const units = await apiData<Array<{ id: string; code: string }>>(req, "/api/master/units");
    const g = units.find((u) => u.code === "g") ?? units[0];
    const m = await apiCall<{ id: string }>(req, "POST", "/api/master/materials", { sku: `SAF-${RUN}`, name: NAME, baseUnitId: g.id, reorderLevel: 5, minStock: 2 });
    expect(m.status, JSON.stringify(m.body?.error)).toBe(200);
    materialId = m.body!.data.id;
    await owner.close();
  });

  test("REORDER-001 Check now raises a low-stock alert for the item; it can be snoozed", async ({ page }) => {
    await page.goto("/procurement/reorder");
    await page.getByRole("tab", { name: /^Alerts/ }).click();
    await page.getByRole("button", { name: "Check now" }).click();
    const row = page.getByRole("table", { name: "Replenishment alerts" }).getByRole("row").filter({ hasText: NAME });
    await expect(row).toBeVisible();
    await row.getByRole("button", { name: "Snooze 4 h" }).click();
    await expect(row).toContainText(/until/);
    await expect(row.getByRole("button", { name: "Unsnooze" })).toBeVisible();
  });

  test("REORDER-002 the item to buy is listed and a purchase request is raised as a draft", async ({ page }) => {
    const outlet = await outletByCode(page.request, CENTRAL);
    await page.goto("/procurement/reorder");
    await expect(page.getByRole("heading", { name: "Reorder" })).toBeVisible();
    const group = page.getByRole("region", { name: "No eligible vendor" });
    const row = group.getByRole("row").filter({ hasText: NAME });
    await expect(row).toBeVisible();
    await row.getByRole("checkbox", { name: `Include ${NAME}` }).check();
    await page.getByRole("button", { name: /^Raise purchase request \(\d+\)$/ }).click();
    const dlg = page.getByRole("dialog", { name: "Raise purchase request" });
    await expect(dlg).toContainText("DRAFT purchase request");
    await dlg.getByRole("button", { name: "Create draft request" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Raised as drafts" })).toBeVisible();

    const indents = await apiData<{ items: Array<{ id: string; status: string }> }>(page.request, `/api/procurement/indents?outletId=${outlet.id}&take=20`);
    const found = [];
    for (const i of indents.items.filter((x) => x.status === "DRAFT")) {
      const d = await apiData<{ status: string; lines: Array<{ materialId: string; qty: string | number }> }>(page.request, `/api/procurement/indents/${i.id}`);
      if (d.lines.some((l) => l.materialId === materialId)) found.push(d);
    }
    expect(found).toHaveLength(1);
    expect(found[0].status).toBe("DRAFT");
    expect(Number(found[0].lines.find((l) => l.materialId === materialId)!.qty)).toBeGreaterThan(0);
  });
});
