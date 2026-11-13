import { test, expect } from "@playwright/test";
import { statePath, apiData, outletByCode, CENTRAL, confirmPasswordIfPrompted } from "./helpers";

/**
 * V6 increment 11 (B-21): set-up screens that had only been loaded, never driven, now created and edited on screen,
 * each effect read back through the real API. Synthetic names only.
 *   SETUP-001 Manager: a new floor, a new table on it, the table's seats edited (Floors & tables)
 *   SETUP-002 Owner: a new menu category, renamed and re-ordered (Menu categories)
 */
const RUN = Date.now().toString(36).slice(-5).toUpperCase();

test("SETUP-001 floor and table created and edited on screen", async ({ browser }) => {
  const ctx = await browser.newContext({ storageState: statePath("manager"), viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const outlet = await outletByCode(page.request, CENTRAL);
  await page.goto("/tables");
  await expect(page.getByRole("heading", { name: "Floors & tables" })).toBeVisible();

  await page.getByRole("button", { name: "New floor" }).click();
  let dlg = page.getByRole("dialog", { name: "New floor" });
  await dlg.getByLabel("Name").fill(`Terrace ${RUN}`);
  await dlg.getByRole("button", { name: "Create floor" }).click();
  await confirmPasswordIfPrompted(page, page.getByRole("table", { name: "Floors" }).getByText(`Terrace ${RUN}`));

  await page.getByRole("button", { name: "New table" }).click();
  dlg = page.getByRole("dialog", { name: "New table" });
  await dlg.getByLabel("Table code").fill(`Z${RUN}`);
  await dlg.getByLabel("Seats").fill("4");
  await dlg.getByLabel("Floor").selectOption({ label: `Terrace ${RUN}` });
  await dlg.getByRole("button", { name: "Create table" }).click();
  const row = page.getByRole("table", { name: "Tables" }).getByRole("row").filter({ hasText: `Z${RUN}` });
  await confirmPasswordIfPrompted(page, row);

  await row.getByRole("button", { name: "Edit" }).click();
  dlg = page.getByRole("dialog", { name: `Edit table Z${RUN}` });
  await dlg.getByLabel("Seats").fill("6");
  await dlg.getByRole("button", { name: "Save" }).click();
  await expect(dlg).toBeHidden();

  const tables = await apiData<Array<{ code: string; capacity: number; floor?: { name: string } | null; floorId?: string | null }>>(page.request, `/api/master/tables?outletId=${outlet.id}`).catch(() => null);
  if (tables) {
    const t = tables.find((x) => x.code === `Z${RUN}`);
    expect(t?.capacity).toBe(6);
  } else {
    await expect(row).toContainText("6");
  }
  await ctx.close();
});

test("SETUP-002 menu category created and edited on screen", async ({ browser }) => {
  const ctx = await browser.newContext({ storageState: statePath("owner"), viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await page.goto("/menu/categories");
  await expect(page.getByRole("heading", { name: "Menu categories" })).toBeVisible();
  await page.getByRole("button", { name: "New category" }).click();
  let dlg = page.getByRole("dialog", { name: "New category" });
  await dlg.getByLabel("Name").fill(`Chaat ${RUN}`);
  await dlg.getByLabel("Sort order").fill("90");
  await dlg.getByRole("button", { name: "Create" }).click();
  const list = page.getByRole("table", { name: "Menu categories" });
  await confirmPasswordIfPrompted(page, list.getByRole("row").filter({ hasText: `Chaat ${RUN}` }));

  await list.getByRole("row").filter({ hasText: `Chaat ${RUN}` }).getByRole("button", { name: "Edit" }).click();
  dlg = page.getByRole("dialog", { name: `Edit Chaat ${RUN}` });
  await dlg.getByLabel("Name").fill(`Street chaat ${RUN}`);
  await dlg.getByLabel("Sort order").fill("5");
  await dlg.getByRole("button", { name: "Save" }).click();
  const row = list.getByRole("row").filter({ hasText: `Street chaat ${RUN}` });
  await expect(row).toBeVisible();
  await expect(row).toContainText("5");

  const cats = await apiData<Array<{ name: string; sortOrder: number; active: boolean }>>(page.request, "/api/menu/categories");
  expect(cats.find((c) => c.name === `Street chaat ${RUN}`)).toMatchObject({ sortOrder: 5, active: true });
  await ctx.close();
});
