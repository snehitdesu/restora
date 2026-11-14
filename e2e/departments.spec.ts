import { test, expect } from "@playwright/test";
import { statePath, apiData, outletByCode, CENTRAL } from "./helpers";

/**
 * V6 increment 11: departments driven on screen (the Outlets half of the row is OUTLET-001).
 *   DEPT-001 the Owner creates a Bakery department on the Departments page, renames it and makes it a Production
 *            department, then deactivates it; the server holds each change and the list shows the status
 */
test.use({ storageState: statePath("owner") });
const RUN = Date.now().toString(36).slice(-5).toUpperCase();
type Dept = { id: string; name: string; kind: string; active: boolean };

test("DEPT-001 a department created, edited and deactivated on screen", async ({ page }) => {
  const outlet = await outletByCode(page.request, CENTRAL);
  const find = async (name: string) => (await apiData<Dept[]>(page.request, `/api/master/departments?outletId=${outlet.id}`)).find((d) => d.name === name);

  await page.goto("/settings/departments");
  await expect(page.getByRole("heading", { name: "Departments" })).toBeVisible();
  await page.getByRole("button", { name: "New department" }).click();
  let dlg = page.getByRole("dialog", { name: "New department" });
  await dlg.getByLabel(/^Name/).fill(`Pastry ${RUN}`);
  await dlg.getByLabel(/^Kind/).selectOption("BAKERY");
  await dlg.getByRole("button", { name: "Create" }).click();
  const table = page.getByRole("table", { name: "Departments" });
  let row = table.getByRole("row").filter({ hasText: `Pastry ${RUN}` });
  await expect(row).toContainText("Bakery");
  await expect.poll(async () => (await find(`Pastry ${RUN}`))?.kind).toBe("BAKERY");

  await row.getByRole("button", { name: "Edit" }).click();
  dlg = page.getByRole("dialog", { name: `Edit Pastry ${RUN}` });
  await dlg.getByLabel(/^Name/).fill(`Pastry room ${RUN}`);
  await dlg.getByLabel(/^Kind/).selectOption("PRODUCTION");
  await dlg.getByRole("button", { name: "Save" }).click();
  row = table.getByRole("row").filter({ hasText: `Pastry room ${RUN}` });
  await expect(row).toContainText("Production");
  const saved = await find(`Pastry room ${RUN}`);
  expect(saved).toMatchObject({ kind: "PRODUCTION", active: true });
  expect(await find(`Pastry ${RUN}`)).toBeUndefined();

  await row.getByRole("button", { name: "Deactivate" }).click();
  await expect(row.getByRole("button", { name: "Activate" })).toBeVisible();
  await expect(row).toContainText(/Inactive/i);
  expect((await find(`Pastry room ${RUN}`))?.active).toBe(false);
});
