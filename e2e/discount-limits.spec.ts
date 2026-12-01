import { test, expect } from "@playwright/test";
import { statePath, apiAs, apiCall, apiData, outletByCode, CENTRAL, confirmPasswordIfPrompted } from "./helpers";

/**
 * V6 increment 11: the Owner's staff discount limits, until now verified through the API only.
 *   DISC-LIMIT-001 the Owner lowers the cashier's limit to 3 % on the Staff screen; a cashier's 5 % discount is then
 *                  refused by the server and a 2 % one accepted; the Owner puts the limit back.
 * Synthetic open-item order; the limits are restored at the end so later specs see the seeded policy.
 */
type Policy = { enforced: boolean; cashierMaxPct: number; managerMaxPct: number; adminMaxPct: number };

test("DISC-LIMIT-001 a limit set on screen is enforced by the server", async ({ browser }) => {
  const ctx = await browser.newContext({ storageState: statePath("owner"), viewport: { width: 1440, height: 1000 } });
  const page = await ctx.newPage();
  const original = await apiData<Policy>(page.request, "/api/staff/discount-policy");
  const setLimits = async (cashier: string, enforced: boolean) => {
    await page.goto("/staff");
    const card = page.locator("section").filter({ has: page.getByRole("heading", { name: "Discount limits" }) }).first();
    await card.getByRole("button", { name: "Change" }).click();
    const dlg = page.getByRole("dialog", { name: "Discount limits" });
    await dlg.getByLabel("Cashier %").fill(cashier);
    const box = dlg.getByLabel("Enforce these limits");
    if ((await box.isChecked()) !== enforced) await box.click();
    await dlg.getByRole("button", { name: "Save limits" }).click();
    await confirmPasswordIfPrompted(page, card.getByText(`${cashier}%`).first());
  };
  try {
    await setLimits("3", true);
    expect(await apiData<Policy>(page.request, "/api/staff/discount-policy")).toMatchObject({ enforced: true, cashierMaxPct: 3 });

    const cashier = await apiAs("cashier");
    const central = await outletByCode(cashier, CENTRAL);
    const dish = (await apiData<Array<{ id: string; price: string | number }>>(cashier, `/api/menu?outletId=${central.id}`)).find((m) => Number(m.price) >= 100)!;
    const order = await apiCall<{ id: string; total: string | number; subtotal: string | number }>(cashier, "POST", "/api/orders", { outletId: central.id, channel: "TAKEAWAY", items: [{ menuItemId: dish.id, qty: 2 }], submit: false });
    expect(order.status, JSON.stringify(order.body?.error)).toBe(200);
    const id = order.body!.data.id;
    const base = Number(order.body!.data.subtotal ?? order.body!.data.total);
    const tooMuch = await apiCall(cashier, "POST", `/api/orders/${id}/discount`, { amount: Math.round(base * 0.05 * 100) / 100, reason: "CUSTOMER_COMPLAINT" }); // 5 %
    expect([403, 422], JSON.stringify(tooMuch.body?.error)).toContain(tooMuch.status);
    const ok = await apiCall(cashier, "POST", `/api/orders/${id}/discount`, { amount: Math.floor(base * 0.02 * 100) / 100, reason: "CUSTOMER_COMPLAINT" }); // 2 %: within 3 %
    expect(ok.status, JSON.stringify(ok.body?.error)).toBe(200);
    await cashier.dispose();
  } finally {
    await setLimits(String(original.cashierMaxPct), original.enforced);
    expect(await apiData<Policy>(page.request, "/api/staff/discount-policy")).toMatchObject({ cashierMaxPct: original.cashierMaxPct, enforced: original.enforced });
    await ctx.close();
  }
});
