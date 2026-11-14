import { test, expect } from "@playwright/test";
import { statePath, apiData, apiCall, outletByCode, confirmPasswordIfPrompted } from "./helpers";

/**
 * V6 increment 11: outlet settings edited on screen ("Outlets, departments: Unverified"; the token settings live here).
 *   OUTLET-001 the Owner sets a token prefix and the phone of Hyderabad Jubilee Hills on the Outlets screen; the server
 *              holds them, and an order confirmed there afterwards gets a token with that prefix. The original settings
 *              are restored at the end (HYDJUB is shared with other specs).
 */
test.use({ storageState: statePath("owner") });
type Outlet = { id: string; code: string; name: string; phone: string | null; tokenPrefix?: string | null };

test("OUTLET-001 token prefix and phone set on the Outlets screen take effect", async ({ page }) => {
  const before = await outletByCode(page.request, "HYDJUB") as unknown as Outlet;
  const edit = async (prefix: string, phone: string) => {
    await page.goto("/settings/outlets");
    const row = page.getByRole("table", { name: "Outlets" }).getByRole("row").filter({ hasText: "HYDJUB" });
    await row.getByRole("button", { name: "Edit" }).click();
    const dlg = page.getByRole("dialog", { name: `Edit ${before.name}` });
    await dlg.getByLabel("Token prefix").fill(prefix);
    await dlg.getByLabel("Phone").fill(phone);
    await dlg.getByRole("button", { name: "Save" }).click();
    await confirmPasswordIfPrompted(page, page.getByRole("heading", { name: "Outlets" }));
    await expect(dlg).toBeHidden();
  };
  try {
    await edit("JH", "+91 90000 11111");
    const after = (await apiData<Outlet[]>(page.request, "/api/master/outlets")).find((o) => o.code === "HYDJUB")!;
    expect(after).toMatchObject({ phone: "+91 90000 11111", tokenPrefix: "JH" });

    const dish = (await apiData<Array<{ id: string }>>(page.request, `/api/menu?outletId=${before.id}`))[0];
    const order = await apiCall<{ id: string; token?: string | null }>(page.request, "POST", "/api/orders", { outletId: before.id, channel: "TAKEAWAY", items: [{ menuItemId: dish.id, qty: 1 }], submit: true });
    expect(order.status, JSON.stringify(order.body?.error)).toBe(200);
    const id = order.body!.data.id;
    const placed = await apiData<{ token: string | null }>(page.request, `/api/orders/${id}`);
    expect(placed.token ?? "").toMatch(/^JH\d+$/);
  } finally {
    await edit(before.tokenPrefix ?? "", before.phone ?? "");
    const restored = (await apiData<Outlet[]>(page.request, "/api/master/outlets")).find((o) => o.code === "HYDJUB")!;
    expect(restored.tokenPrefix ?? "").toBe(before.tokenPrefix ?? "");
  }
});
