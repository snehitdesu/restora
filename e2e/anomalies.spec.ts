import { test, expect } from "@playwright/test";
import { statePath, apiData, apiCall, outletByCode, CENTRAL } from "./helpers";

/**
 * V6 increment 11: anomalies and notifications driven on screen (until now service tests only).
 * Setup (API, Owner): a material of this run bought twice from the same vendor, at ₹100 and then ₹300 (a 200% rise).
 *   ANOMALY-001 "Run detection" on the Anomalies screen raises a HIGH price-spike anomaly for it; the Owner
 *               acknowledges it and then resolves it with a note, and the note is shown
 *   ANOMALY-002 the anomaly also arrived as a notification; "Mark read" moves it out of the Unread view
 */
test.use({ storageState: statePath("owner") });
const RUN = Date.now().toString(36).slice(-5).toUpperCase();
let materialId = "";
const materialName = `Cardamom ${RUN}`;

test.describe.serial("anomalies and notifications", () => {
  test.beforeAll(async ({ browser }) => {
    const ctx = await browser.newContext({ storageState: statePath("owner") });
    const req = ctx.request;
    const outlet = await outletByCode(req, CENTRAL);
    const units = await apiData<Array<{ id: string; code: string }>>(req, "/api/master/units");
    const kg = (units.find((u) => u.code === "kg") ?? units[0]).id;
    const m = await apiCall<{ id: string }>(req, "POST", "/api/master/materials", { sku: `CRD-${RUN}`, name: materialName, baseUnitId: kg });
    expect(m.status, JSON.stringify(m.body?.error)).toBe(200);
    materialId = m.body!.data.id;
    const vendors = await apiData<{ items: Array<{ id: string; active: boolean }> }>(req, "/api/master/vendors?take=200");
    const vendorId = vendors.items.find((v) => v.active)!.id;
    for (const rate of [100, 300]) {
      const grn = await apiCall<{ id: string }>(req, "POST", "/api/procurement/grns", { outletId: outlet.id, vendorId, lines: [{ materialId, qty: 1, rate }] });
      expect(grn.status, JSON.stringify(grn.body?.error)).toBe(200);
      expect((await apiCall(req, "POST", `/api/procurement/grns/${grn.body!.data.id}/post`)).status).toBe(200);
    }
    await ctx.close();
  });

  test("ANOMALY-001 detection raises a price spike; it is acknowledged and resolved with a note", async ({ page }) => {
    await page.goto("/anomalies");
    await expect(page.getByRole("heading", { name: "Anomalies" })).toBeVisible();
    await page.getByRole("button", { name: "Run detection" }).click();
    await expect(page.getByText(/^Detection finished — \d+ new/)).toBeVisible();
    await page.locator("#filter-status").selectOption("");
    // OBS-V6-02: the message names the material (and vendor), never the database id.
    const row = page.getByRole("table", { name: "Anomalies" }).getByRole("row").filter({ hasText: materialName });
    await expect(row).toHaveCount(1);
    await expect(row).not.toContainText(materialId);
    await expect(row).toContainText("Price spike");
    await expect(row).toContainText(/High/i);
    await expect(row).toContainText("200% above prior avg 100");

    await row.getByRole("button", { name: "Acknowledge" }).click();
    await expect(row).toContainText(/Acknowledged/i);
    await row.getByRole("button", { name: "Resolve" }).click();
    const dlg = page.getByRole("dialog", { name: "Resolve anomaly?" });
    await dlg.getByLabel(/Resolution note/).fill(`Saffron season price ${RUN}`);
    await dlg.getByRole("button", { name: "Confirm" }).click();
    await expect(row).toContainText(/Resolved/i);
    await expect(row).toContainText(`Note: Saffron season price ${RUN}`);
  });

  test("ANOMALY-002 the anomaly arrived as a notification and can be marked read", async ({ page }) => {
    await page.goto("/notifications");
    await expect(page.getByRole("heading", { name: "Notifications" })).toBeVisible();
    const table = page.getByRole("table", { name: "Notifications" });
    const row = table.getByRole("row").filter({ hasText: materialName });
    await expect(row).toHaveCount(1);
    await expect(row).not.toContainText(materialId);
    await expect(row).toContainText("Anomaly: PRICE_SPIKE");
    await row.getByRole("button", { name: "Mark read" }).click();
    await expect(row).toHaveCount(0);
    await page.getByRole("tab", { name: "All" }).click();
    await expect(table.getByRole("row").filter({ hasText: materialName })).toContainText("Read");
  });
});
