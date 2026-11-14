import { test, expect } from "@playwright/test";
import { statePath, apiData, apiCall, outletByCode, stockQty, CENTRAL } from "./helpers";

/**
 * V6 increment 11: sub-recipe production batches driven on screen (until now service tests and UI unit tests only).
 * The Owner sets up (API) two raw materials received on a GRN and an approved, batch-produced sub-recipe that turns
 * 0.5 kg of each into 1 kg of paste; everything is named with this run's suffix.
 *   PROD-BATCH-001 the Manager plans a batch of 2 on the Production screen, starts it and completes it with an actual
 *                  output of 1.9; the batch shows Completed with its cost, the inputs left stock and the output arrived
 */
test.use({ storageState: statePath("manager") });
const RUN = Date.now().toString(36).slice(-5).toUpperCase();
const PASTE = `Ginger garlic paste ${RUN}`;

test("PROD-BATCH-001 a sub-recipe batch planned, started and completed on screen", async ({ page, browser }) => {
  const outlet = await outletByCode(page.request, CENTRAL);
  const owner = await browser.newContext({ storageState: statePath("owner") });
  const req = owner.request;
  const units = await apiData<Array<{ id: string; code: string }>>(req, "/api/master/units");
  const kg = (units.find((u) => u.code === "kg") ?? units[0]).id;
  const mk = async (sku: string, name: string) => {
    const r = await apiCall<{ id: string }>(req, "POST", "/api/master/materials", { sku: `${sku}-${RUN}`, name, baseUnitId: kg });
    expect(r.status, JSON.stringify(r.body?.error)).toBe(200);
    return r.body!.data.id;
  };
  const ginger = await mk("GIN", `Ginger ${RUN}`);
  const garlic = await mk("GAR", `Garlic ${RUN}`);
  const paste = await mk("GGP", PASTE);
  const vendors = await apiData<{ items: Array<{ id: string; active: boolean }> }>(req, "/api/master/vendors?take=200");
  const grn = await apiCall<{ id: string }>(req, "POST", "/api/procurement/grns", { outletId: outlet.id, vendorId: vendors.items.find((v) => v.active)!.id,
    lines: [{ materialId: ginger, qty: 10, rate: 100 }, { materialId: garlic, qty: 10, rate: 150 }] });
  expect(grn.status, JSON.stringify(grn.body?.error)).toBe(200);
  expect((await apiCall(req, "POST", `/api/procurement/grns/${grn.body!.data.id}/post`)).status).toBe(200);
  const recipe = await apiCall<{ recipe: { id: string }; version: { id: string } }>(req, "POST", "/api/recipes", {
    name: PASTE, outputType: "SUB_RECIPE", outputMaterialId: paste, stocked: true, yieldQty: 1,
    lines: [{ componentType: "MATERIAL", materialId: ginger, qty: 0.5 }, { componentType: "MATERIAL", materialId: garlic, qty: 0.5 }],
  });
  expect(recipe.status, JSON.stringify(recipe.body?.error)).toBe(200);
  expect((await apiCall(req, "POST", `/api/recipes/versions/${recipe.body!.data.version.id}/approve`)).status).toBe(200);
  await owner.close();
  const before = { ginger: await stockQty(page.request, outlet.id, ginger), garlic: await stockQty(page.request, outlet.id, garlic), paste: await stockQty(page.request, outlet.id, paste) };

  await page.goto("/inventory/production");
  await expect(page.getByRole("heading", { name: "Production", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Plan batch" }).click();
  const dlg = page.getByRole("dialog", { name: "Plan production batch" });
  await dlg.getByLabel(/^Sub-recipe/).selectOption({ label: PASTE });
  await dlg.getByLabel(/^Planned qty/).fill("2");
  await dlg.getByLabel(/^Batch no\./).fill(`GGP-${RUN}`);
  await dlg.getByRole("button", { name: "Create batch" }).click();

  await expect(page.getByRole("heading", { name: /^Batch PRD-/ })).toBeVisible();
  const inputs = page.getByRole("table", { name: "Production inputs" });
  await expect(inputs).toContainText(`Ginger ${RUN}`);
  await expect(inputs).toContainText(`Garlic ${RUN}`);
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await expect(page.getByText("Batch started")).toBeVisible();
  await page.getByRole("button", { name: "Complete", exact: true }).click();
  const done = page.getByRole("dialog", { name: /^Complete PRD-/ });
  await done.getByLabel(/^Actual output/).fill("1.9");
  await done.getByRole("button", { name: "Complete batch" }).click();
  await expect(page.getByText("Completed", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Batch cost", { exact: true })).toBeVisible();

  // Inputs left stock (1 kg each for a planned 2) and 1.9 kg of paste arrived.
  await expect.poll(() => stockQty(page.request, outlet.id, paste)).toBeCloseTo(before.paste + 1.9, 6);
  expect(await stockQty(page.request, outlet.id, ginger)).toBeCloseTo(before.ginger - 1, 6);
  expect(await stockQty(page.request, outlet.id, garlic)).toBeCloseTo(before.garlic - 1, 6);
});
