/**
 * The cash side of the till, which the 2026-11-13 audit found built but never driven on screen:
 *
 *   DRAWER-001 the Cashier opens the drawer with a float, a pay-out larger than the drawer holds is refused, a pay-out
 *              and a pay-in are recorded, a cash sale lands in the expected cash, the drawer is closed with a short
 *              count and the server's variance is exactly the shortfall; closing twice is refused; the Kitchen cannot
 *              open a drawer. (The drawer is closed at the end so the day close in money-desk.spec can still run.)
 *   PETTY-001  the Manager tops up petty cash, records an expense, is refused an expense larger than the box holds and
 *              an adjustment without a reason, records a reasoned adjustment; the balance follows exactly; a Cashier
 *              cannot record petty cash.
 *   REFUND-001 the Manager refunds part of a cash payment from Payments & refunds (password confirmation), the refund
 *              is listed with its reason and who made it, a repeated submission with the same key refunds once, more
 *              than what is left is refused by the server, the rest is refunded and the payment can no longer be
 *              refunded; a Cashier has no refund action and the API refuses one.
 *
 * Synthetic seed data only. Effects are read back through the real API.
 */
import { test, expect, type APIRequestContext, type Page } from "@playwright/test";
import { type Locator } from "@playwright/test";
import { statePath, outletByCode, apiData, apiCall, CENTRAL, reauthDialog, confirmPassword } from "./helpers";

const RUN = Date.now().toString(36);
type Drawer = { id: string; status: string; openingFloat: number; expectedCash: number | null; closingCount: number | null; variance: number | null };
type Payment = { id: string; status: string; amount: number; refunded: number };

/** A settled takeaway order paid in cash, made through the real API as the given session. */
async function cashSale(req: APIRequestContext, outletId: string, amount: number) {
  const order = await apiCall<{ id: string }>(req, "POST", "/api/orders", { outletId, channel: "TAKEAWAY" });
  expect(order.body?.ok, JSON.stringify(order.body?.error)).toBe(true);
  const id = order.body!.data.id;
  expect((await apiCall(req, "POST", `/api/orders/${id}/items`, { name: `E2E cash item ${RUN}`, qty: 1, unitPrice: amount })).body?.ok).toBe(true);
  const total = Number((await apiData<{ total: string }>(req, `/api/orders/${id}`)).total);
  const pay = await apiCall<{ id: string }>(req, "POST", "/api/payments", { orderId: id, method: "CASH", amount: total });
  expect(pay.body?.ok, JSON.stringify(pay.body?.error)).toBe(true);
  expect((await apiCall<{ orderSettled: boolean }>(req, "POST", `/api/payments/${pay.body!.data.id}/verify`, {})).body?.data.orderSettled).toBe(true);
  return { orderId: id, paymentId: pay.body!.data.id, total };
}
/** After a sensitive submit: wait until the password prompt appears or the dialog closes on its own, and answer the prompt. */
async function confirmIfAsked(page: Page, dialog: Locator) {
  await expect.poll(async () => (await reauthDialog(page).isVisible()) || !(await dialog.isVisible()), { timeout: 15_000 }).toBe(true);
  if (await reauthDialog(page).isVisible()) await confirmPassword(page);
}
const drawers = (req: APIRequestContext, outletId: string) => apiData<{ items: Drawer[] }>(req, `/api/finance/drawer?outletId=${outletId}&take=50`).then((d) => d.items);
async function cashInOut(page: Page, type: "Cash out (pay-out)" | "Cash in (pay-in)", amount: string, reason: string) {
  await page.getByRole("table", { name: "Drawer sessions" }).getByRole("button", { name: "Cash in/out" }).click();
  const dlg = page.getByRole("dialog", { name: "Cash in / out" });
  await dlg.getByLabel(/^Type/).selectOption({ label: type });
  await dlg.getByLabel(/^Amount/).fill(amount);
  await dlg.getByLabel(/^Reason/).fill(reason);
  await dlg.getByRole("button", { name: "Record" }).click();
  return dlg;
}

test.describe.serial("cash at the till", () => {
  test("DRAWER-001 open, pay-out refused when too large, pay-out, pay-in, a sale, close short: the variance is the shortfall", async ({ browser }) => {
    const ctx = await browser.newContext({ storageState: statePath("cashier"), viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    const kitchen = await browser.newContext({ storageState: statePath("kitchen") });
    try {
      const outlet = await outletByCode(page.request, CENTRAL);
      expect((await drawers(page.request, outlet.id)).filter((d) => d.status === "OPEN"), "no drawer may be open before this test").toHaveLength(0);

      await page.goto("/finance/drawer");
      await page.getByRole("button", { name: "Open drawer" }).click();
      const open = page.getByRole("dialog", { name: "Open cash drawer" });
      await open.getByLabel(/^Opening float/).fill("2000");
      await open.getByRole("button", { name: "Open drawer" }).click();
      await expect(page.getByRole("table", { name: "Drawer sessions" }).getByRole("row").filter({ hasText: "Open" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Open drawer" })).toHaveCount(0); // one open drawer at a time
      const session = (await drawers(page.request, outlet.id)).find((d) => d.status === "OPEN")!;

      const tooMuch = await cashInOut(page, "Cash out (pay-out)", "5000", "Supplier paid from the till");
      await expect(tooMuch.getByText(/Pay-out ₹5000 exceeds the ₹2000 the drawer should hold/)).toBeVisible();
      await tooMuch.getByRole("button", { name: "Cancel" }).click();

      await expect(await cashInOut(page, "Cash out (pay-out)", "150", `Milk delivery ${RUN}`)).toBeHidden();
      await expect(await cashInOut(page, "Cash in (pay-in)", "500", "Float top-up")).toBeHidden();

      const sale = await cashSale(page.request, outlet.id, 240);

      await page.reload();
      await page.getByRole("table", { name: "Drawer sessions" }).getByRole("button", { name: "Close", exact: true }).click();
      const close = page.getByRole("dialog", { name: "Close cash drawer" });
      const expected = 2000 - 150 + 500 + sale.total;
      await close.getByLabel(/^Counted cash/).fill(String(expected - 10));
      await close.getByRole("button", { name: "Close drawer" }).click();
      // A non-zero variance is announced as a warning (an alert), not as a plain status.
      await expect(page.getByRole("alert").filter({ hasText: /Drawer closed/ })).toContainText("variance -₹10.00");

      const closed = (await drawers(page.request, outlet.id)).find((d) => d.id === session.id)!;
      expect(closed.status).toBe("CLOSED");
      expect(Number(closed.expectedCash)).toBeCloseTo(expected, 2);
      expect(Number(closed.closingCount)).toBeCloseTo(expected - 10, 2);
      expect(Number(closed.variance)).toBeCloseTo(-10, 2);
      // Closing twice is refused, and nothing changes.
      expect((await apiCall(page.request, "POST", `/api/finance/drawer/${session.id}/close`, { closingCount: 1 })).status).toBeGreaterThanOrEqual(400);
      expect(Number((await drawers(page.request, outlet.id)).find((d) => d.id === session.id)!.closingCount)).toBeCloseTo(expected - 10, 2);
      await page.reload();
      await expect(page.getByRole("table", { name: "Drawer sessions" }).getByRole("row").filter({ hasText: "Closed" }).first()).toBeVisible();

      // The kitchen takes no money.
      const kp = await kitchen.newPage();
      expect((await apiCall(kp.request, "POST", "/api/finance/drawer/open", { outletId: outlet.id, openingFloat: 100 })).status).toBe(403);
    } finally {
      await ctx.close();
      await kitchen.close();
    }
  });

  test("PETTY-001 top-up, expense, refusals, reasoned adjustment: the balance follows exactly", async ({ browser }) => {
    const ctx = await browser.newContext({ storageState: statePath("manager"), viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    const cashier = await browser.newContext({ storageState: statePath("cashier") });
    try {
      const outlet = await outletByCode(page.request, CENTRAL);
      const balance = async () => Number((await apiData<{ balance: number }>(page.request, `/api/finance/petty-cash/balance?outletId=${outlet.id}`)).balance);
      const start = await balance();

      await page.goto("/finance/petty-cash");
      const entry = async (type: string, amount: string, extra: { category?: string; reason?: string; direction?: string } = {}) => {
        await page.getByRole("button", { name: "New entry" }).click();
        const dlg = page.getByRole("dialog", { name: "Petty cash entry" });
        await dlg.getByLabel(/^Type/).selectOption({ label: type });
        await dlg.getByLabel(/^Amount/).fill(amount);
        if (extra.direction) await dlg.getByLabel(/^Direction/).selectOption({ label: extra.direction });
        if (extra.category) await dlg.getByLabel("Category").fill(extra.category);
        if (extra.reason) await dlg.getByLabel("Reason").fill(extra.reason);
        await dlg.getByRole("button", { name: "Record" }).click();
        return dlg;
      };

      await expect(await entry("Add", "1000", { reason: `Top-up ${RUN}` })).toBeHidden();
      expect(await balance()).toBeCloseTo(start + 1000, 2);
      await expect(await entry("Expense", "250", { category: "Cleaning", reason: `Mops ${RUN}` })).toBeHidden();
      expect(await balance()).toBeCloseTo(start + 750, 2);

      // More than the box holds is refused.
      const tooMuch = await entry("Expense", String(Math.ceil(start + 751)), { category: "Repairs" });
      await expect(tooMuch.getByText(/Insufficient petty cash/)).toBeVisible();
      await tooMuch.getByRole("button", { name: "Cancel" }).click();
      // An adjustment must say why.
      const noReason = await entry("Adjust", "10", { direction: "Out of the box" });
      await expect(noReason.getByText("ADJUST requires a reason")).toBeVisible();
      await noReason.getByRole("button", { name: "Cancel" }).click();
      expect(await balance()).toBeCloseTo(start + 750, 2);

      await expect(await entry("Adjust", "10", { direction: "Out of the box", reason: "Counted short" })).toBeHidden();
      expect(await balance()).toBeCloseTo(start + 740, 2);
      await page.reload();
      const table = page.getByRole("table", { name: "Petty cash" });
      await expect(table.getByRole("row").filter({ hasText: `Mops ${RUN}` })).toContainText("Cleaning");
      await expect(table.getByRole("row").filter({ hasText: "Counted short" })).toBeVisible();

      // A cashier cannot record petty cash.
      const cp = await cashier.newPage();
      expect((await apiCall(cp.request, "POST", "/api/finance/petty-cash", { outletId: outlet.id, type: "ADD", amount: 5 })).status).toBe(403);
    } finally {
      await ctx.close();
      await cashier.close();
    }
  });

  test("REFUND-001 part refund with confirmation, idempotent retry, over-refund refused, the rest, then no more", async ({ browser }) => {
    const cashier = await browser.newContext({ storageState: statePath("cashier"), viewport: { width: 1440, height: 900 } });
    const cp = await cashier.newPage();
    const ctx = await browser.newContext({ storageState: statePath("manager"), viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    try {
      const outlet = await outletByCode(cp.request, CENTRAL);
      const sale = await cashSale(cp.request, outlet.id, 437);
      const paymentOf = async () => (await apiData<{ items: Payment[] }>(page.request, `/api/finance/payments?outletId=${outlet.id}&take=100`)).items.find((p) => p.id === sale.paymentId)!;
      expect(Number((await paymentOf()).amount)).toBeCloseTo(sale.total, 2);

      // The cashier has no refund action, and the API refuses one. Since V6 B-11 the cashier does not see the payments
      // list at all (no finance.view): the screen says it is not available and the API answers 403.
      await cp.goto("/finance/payments");
      await expect(cp.getByRole("heading", { name: "Not available" })).toBeVisible();
      await expect(cp.getByRole("table", { name: "Payments" })).toHaveCount(0);
      expect((await apiCall(cp.request, "GET", `/api/finance/payments?outletId=${outlet.id}&take=5`)).status).toBe(403);
      expect((await apiCall(cp.request, "POST", `/api/payments/${sale.paymentId}/refund`, { amount: 1, reason: "Not allowed", idempotencyKey: `e2e-${RUN}-x` })).status).toBe(403);

      await page.goto("/finance/payments");
      const row = page.getByRole("table", { name: "Payments" }).getByRole("row").filter({ hasText: `₹${sale.total.toFixed(2)}` }).first();
      await row.getByRole("button", { name: "Refund" }).click();
      const dlg = page.getByRole("dialog", { name: "Refund Cash payment" });
      await dlg.getByLabel(/^Amount/).fill("100");
      await dlg.getByLabel(/^Reason/).fill(`Wrong dish ${RUN}`);
      await dlg.getByRole("button", { name: "Refund" }).click();
      await confirmIfAsked(page, dlg);
      await expect(dlg).toBeHidden();
      await expect.poll(async () => Number((await paymentOf()).refunded)).toBeCloseTo(100, 2);

      // Listed with its reason and who refunded.
      await page.getByRole("tab", { name: "Refunds" }).click();
      await expect(page.getByRole("table", { name: "Refunds" }).getByRole("row").filter({ hasText: `Wrong dish ${RUN}` })).toContainText("Manoj Manager");

      // The API: a retried request with the same key refunds once; more than is left is refused.
      const key = `e2e-${RUN}-retry`;
      const first = await apiCall(page.request, "POST", `/api/payments/${sale.paymentId}/refund`, { amount: 37, reason: "Retry test", idempotencyKey: key });
      {
        expect(first.status, JSON.stringify(first.body?.error)).toBeLessThan(300);
        const again = await apiCall(page.request, "POST", `/api/payments/${sale.paymentId}/refund`, { amount: 37, reason: "Retry test", idempotencyKey: key });
        expect(again.status).toBeLessThan(300);
        expect(Number((await paymentOf()).refunded)).toBeCloseTo(137, 2);
        const over = await apiCall(page.request, "POST", `/api/payments/${sale.paymentId}/refund`, { amount: sale.total, reason: "Too much", idempotencyKey: `e2e-${RUN}-over` });
        expect(over.status).toBe(422);
        expect(Number((await paymentOf()).refunded)).toBeCloseTo(137, 2);
      }

      // The rest, through the screen: the payment then offers no refund.
      await page.getByRole("tab", { name: "Payments" }).click();
      const left = sale.total - Number((await paymentOf()).refunded);
      await page.getByRole("table", { name: "Payments" }).getByRole("row").filter({ hasText: `₹${sale.total.toFixed(2)}` }).first().getByRole("button", { name: "Refund" }).click();
      const rest = page.getByRole("dialog", { name: "Refund Cash payment" });
      await expect(rest.getByLabel(/^Amount/)).toHaveValue(String(left));
      await rest.getByLabel(/^Reason/).fill("Guest left unhappy");
      await rest.getByRole("button", { name: "Refund" }).click();
      await confirmIfAsked(page, rest);
      await expect(rest).toBeHidden();
      await expect.poll(async () => Number((await paymentOf()).refunded)).toBeCloseTo(sale.total, 2);
      await page.reload();
      await expect(page.getByRole("table", { name: "Payments" }).getByRole("row").filter({ hasText: `₹${sale.total.toFixed(2)}` }).first().getByRole("button", { name: "Refund" })).toHaveCount(0);
    } finally {
      await cashier.close();
      await ctx.close();
    }
  });
});
