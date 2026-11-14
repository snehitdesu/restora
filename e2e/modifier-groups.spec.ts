import { test, expect } from "@playwright/test";
import { statePath, apiData, confirmPasswordIfPrompted } from "./helpers";

/**
 * V6 increment 11: creating a modifier group and its options on screen ("creating a group on screen Unverified").
 *   MOD-SCREEN-001 the Owner creates a group "choose 1 to 2", adds two priced options, and the server holds exactly that
 *                  rule and those prices; a minimum above the maximum is refused on screen with nothing saved.
 */
test.use({ storageState: statePath("owner") });
const RUN = Date.now().toString(36).slice(-5);
type Group = { id: string; name: string; minSelect: number; maxSelect: number; options?: Array<{ name: string; priceDelta: string | number }> };

test("MOD-SCREEN-001 a modifier group with its rule and options, created on screen", async ({ page }) => {
  const name = `Toppings ${RUN}`;
  await page.goto("/menu/modifiers");
  await expect(page.getByRole("heading", { name: "Modifiers" })).toBeVisible();

  // An impossible rule is refused and saves nothing.
  await page.getByRole("button", { name: "New group" }).click();
  let dlg = page.getByRole("dialog", { name: "New modifier group" });
  await dlg.getByLabel("Name").fill(`Bad ${RUN}`);
  await dlg.getByLabel("Minimum choices").fill("3");
  await dlg.getByLabel("Maximum choices").fill("1");
  await dlg.getByRole("button", { name: "Create group" }).click();
  await confirmPasswordIfPrompted(page, dlg.getByRole("alert").first());
  await expect(dlg).toBeVisible();
  await dlg.getByRole("button", { name: "Cancel" }).click();
  expect((await apiData<Group[]>(page.request, "/api/menu/modifier-groups")).some((g) => g.name === `Bad ${RUN}`)).toBe(false);

  await page.getByRole("button", { name: "New group" }).click();
  dlg = page.getByRole("dialog", { name: "New modifier group" });
  await dlg.getByLabel("Name").fill(name);
  await dlg.getByLabel("Minimum choices").fill("1");
  await dlg.getByLabel("Maximum choices").fill("2");
  await dlg.getByRole("button", { name: "Create group" }).click();
  await expect(dlg).toBeHidden();
  const card = page.locator("section").filter({ hasText: name }).first();
  await expect(card).toBeVisible();

  for (const [opt, price] of [["Olives", "20"], ["Jalapeno", "15.50"]] as const) {
    await card.getByRole("button", { name: "Option" }).click();
    const o = page.getByRole("dialog", { name: `Add option to ${name}` });
    await o.getByLabel("Name").fill(`${opt} ${RUN}`);
    await o.getByLabel(/^Extra price/).fill(price);
    await o.getByRole("button", { name: "Add option" }).click();
    await expect(o).toBeHidden();
  }

  const g = (await apiData<Group[]>(page.request, "/api/menu/modifier-groups")).find((x) => x.name === name)!;
  expect(g).toMatchObject({ minSelect: 1, maxSelect: 2 });
  const opts = (g.options ?? []).map((o) => [o.name, Number(o.priceDelta)]);
  expect(opts).toEqual(expect.arrayContaining([[`Olives ${RUN}`, 20], [`Jalapeno ${RUN}`, 15.5]]));
});
