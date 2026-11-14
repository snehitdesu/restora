import { test, expect } from "@playwright/test";
import { statePath, apiData, apiCall, outletByCode, openPos, addSimpleItem, newItems, CENTRAL } from "./helpers";

/**
 * V6 increment 11: the POS "Suggest" strip driven on screen (until now component and service tests only).
 * The seed has no pairing history, so the spec first makes two paid takeaway orders (API, Cashier) of Mutton Biryani with
 * Masala Chai: guests "really ordered them together", which is the strongest reason the server gives.
 *   UPSELL-001 the Cashier puts Mutton Biryani on a new order: the Suggestions strip shows exactly the dishes the server
 *              suggests for it, each with its reason; tapping the first suggestion adds that dish to the order (or asks
 *              for its options, the same as a tap on the menu would)
 */
test.use({ storageState: statePath("cashier") });
type Hint = { menuItemId: string; name: string; price: number; reason: string; text: string };

test("UPSELL-001 suggestions for the order are shown and one tap adds the dish", async ({ page }) => {
  const outlet = await outletByCode(page.request, CENTRAL);
  const menu = await apiData<Array<{ id: string; name: string }>>(page.request, `/api/menu?outletId=${outlet.id}&activeOnly=true`);
  const biryani = menu.find((m) => m.name === "Mutton Biryani")!;
  const chai = menu.find((m) => m.name === "Masala Chai")!;
  for (let i = 0; i < 2; i++) {
    const o = await apiCall<{ id: string }>(page.request, "POST", "/api/orders", { outletId: outlet.id, channel: "TAKEAWAY" });
    expect(o.body?.ok, JSON.stringify(o.body?.error)).toBe(true);
    const id = o.body!.data.id;
    for (const m of [biryani, chai]) {
      const add = await apiCall(page.request, "POST", `/api/orders/${id}/items`, { menuItemId: m.id, qty: 1 });
      expect(add.body?.ok, `${m.name}: ${JSON.stringify(add.body?.error)}`).toBe(true);
    }
    const total = Number((await apiData<{ total: string }>(page.request, `/api/orders/${id}`)).total);
    const pay = await apiCall<{ id: string }>(page.request, "POST", "/api/payments", { orderId: id, method: "CASH", amount: total }, { "idempotency-key": `e2e-upsell-${Date.now()}-${i}` });
    expect(pay.body?.ok, JSON.stringify(pay.body?.error)).toBe(true);
    expect((await apiCall<{ orderSettled: boolean }>(page.request, "POST", `/api/payments/${pay.body!.data.id}/verify`, {})).body?.data.orderSettled).toBe(true);
  }
  const hints = await apiData<Hint[]>(page.request, `/api/menu/upsell?outletId=${outlet.id}&items=${biryani.id}&limit=3`);
  expect(hints.find((h) => h.name === "Masala Chai")?.reason).toBe("PAIRS_WITH");

  await openPos(page);
  await addSimpleItem(page, "Mutton Biryani");
  const strip = page.getByRole("region", { name: "Suggestions" });
  await expect(strip.getByRole("button")).toHaveCount(hints.length);
  for (const h of hints) {
    const b = strip.getByRole("button", { name: new RegExp(`^Add ${h.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`) });
    await expect(b).toBeVisible();
    await expect(b).toContainText(h.text);
  }

  const first = hints[0];
  await strip.getByRole("button", { name: new RegExp(`^Add ${first.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`) }).click();
  const options = page.getByRole("dialog");
  await expect(newItems(page).getByText(first.name, { exact: false }).or(options).first()).toBeVisible();
  if (await options.isVisible()) await expect(options).toContainText(first.name);
  else await expect(newItems(page)).toContainText(first.name);
});
