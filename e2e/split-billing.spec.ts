import { test, expect, type Request } from "@playwright/test";
import { statePath, order, openPos, addSimpleItem, apiData, apiCall, apiAs, outletByCode, materialByName, ledgerForOrder, CENTRAL } from "./helpers";

/**
 * Split billing at the counter POS (the RESTORA Desktop till), on the disposable e2e database:
 *  - SPLIT-001 split one dish off a running bill onto a new bill, then share the original bill equally between two
 *    people: each share is its own payment with its label, the first share's acknowledgment says the bill is not
 *    settled, and the bill is PAID (one invoice) only after the second share.
 *  - SPLIT-002 merge one bill into another, pay in equal shares, print the first share's acknowledgment (window.print
 *    counted: no physical printer); stock is consumed once, when the last share settles the bill.
 *  - SPLIT-003 a share the till started before a restart is shown after it to confirm, and is never charged again.
 */
test.use({ storageState: statePath("cashier") });

const isOrderCreate = (r: Request) => r.method() === "POST" && new URL(r.url()).pathname === "/api/orders";
const isSplit = (r: Request) => r.method() === "POST" && /\/api\/orders\/[^/]+\/split$/.test(new URL(r.url()).pathname);
const isPaymentCreate = (r: Request) => r.method() === "POST" && new URL(r.url()).pathname === "/api/payments";

test.describe("split billing", () => {
  test("SPLIT-001 split a dish onto a new bill, then pay the bill in two equal shares", async ({ page, browser }) => {
    await openPos(page);
    await page.getByRole("radio", { name: "Takeaway" }).click();
    await addSimpleItem(page, "Cold Coffee");
    await addSimpleItem(page, "Cold Coffee");
    await addSimpleItem(page, "Masala Chai");
    const created = page.waitForResponse((r) => isOrderCreate(r.request()));
    await page.getByRole("button", { name: "Send to kitchen" }).click();
    const orderId = ((await (await created).json()) as { data: { id: string } }).data.id;
    expect(Number((await order(page.request, orderId)).total)).toBe(378); // 2 x 168 + 42

    // Split: the chai goes to a new bill.
    await page.getByRole("toolbar", { name: "Bill actions" }).getByRole("button", { name: "Split bill" }).click();
    const split = page.getByRole("dialog", { name: "Split bill" });
    await split.getByRole("button", { name: "One more Masala Chai" }).click();
    await expect(split.getByTestId("new-total")).toHaveText("₹42.00");
    await expect(split.getByTestId("kept-total")).toHaveText("₹336.00");
    const splitDone = page.waitForResponse((r) => isSplit(r.request()));
    await split.getByRole("button", { name: "Move to new bill" }).click();
    const newId = ((await (await splitDone).json()) as { data: { order: { id: string } } }).data.order.id;
    const done = page.getByRole("dialog", { name: "Bill split" });
    await expect(done.getByText(/New bill/)).toBeVisible();
    await done.getByRole("button", { name: "Stay on this bill" }).click();
    expect(Number((await order(page.request, orderId)).total)).toBe(336);
    expect(Number((await order(page.request, newId)).total)).toBe(42);

    // Equal shares: 336 between two people.
    await page.getByRole("toolbar", { name: "Bill actions" }).getByRole("button", { name: "Equal shares" }).click();
    const dlg = page.getByRole("dialog", { name: "Take payment" });
    await expect(dlg.getByRole("radio", { name: "Equal shares" })).toHaveAttribute("aria-checked", "true");
    await expect(dlg.getByTestId("next-share")).toContainText("Share 1 of 2");
    await dlg.getByRole("button", { name: "₹500.00" }).click();
    await expect(dlg.getByText("Change to return: ₹332.00")).toBeVisible();
    const first = page.waitForResponse((r) => isPaymentCreate(r.request()));
    await dlg.getByRole("button", { name: "Charge ₹168.00 · Share 1 of 2" }).click();
    const firstId = ((await (await first).json()) as { data: { id: string } }).data.id;
    await expect(dlg.getByRole("link", { name: "Print acknowledgment" })).toHaveAttribute("href", `/pos/payment/${firstId}`);
    expect((await order(page.request, orderId)).status).not.toBe("PAID");

    // The first share's acknowledgment: received, change, and the bill NOT settled.
    const ackPage = await (await browser.newContext({ storageState: statePath("cashier") })).newPage();
    await ackPage.goto(`/pos/payment/${firstId}`);
    const ack = ackPage.getByRole("article", { name: /Payment acknowledgment/ });
    await expect(ack).toContainText("Share 1 of 2");
    await expect(ack).toContainText("Not a tax invoice");
    await expect(ack.getByTestId("ack-state")).toHaveText("Part payment · bill not settled");
    await ackPage.close();

    await expect(dlg.getByTestId("next-share")).toContainText("Share 2 of 2");
    await dlg.getByRole("radio", { name: "Card" }).click();
    await dlg.getByRole("button", { name: "Charge ₹168.00 · Share 2 of 2" }).click();
    await expect(dlg.getByText("Paid in full")).toBeVisible();

    const paid = await order(page.request, orderId);
    expect(paid.status).toBe("PAID");
    const labelled = await apiData<{ payments: Array<{ status: string; amount: string; shareIndex: number; shareCount: number; tendered: string | null }> }>(page.request, `/api/orders/${orderId}`);
    expect(labelled.payments.map((p) => [p.status, Number(p.amount), p.shareIndex, p.shareCount]).sort()).toEqual([["SUCCESS", 168, 1, 2], ["SUCCESS", 168, 2, 2]]);
    expect(labelled.payments.find((p) => p.shareIndex === 1)!.tendered).toBe("500");
    // The new bill is still open on its own, unpaid.
    expect((await order(page.request, newId)).status).not.toBe("PAID");
  });

  test("SPLIT-002 merge two bills, pay in equal shares, print the first share's acknowledgment; stock is used once, at the last share", async ({ page, browser }) => {
    const mgr = await apiAs("manager");
    const outlet = await outletByCode(page.request, CENTRAL);
    const milk = await materialByName(mgr, "Milk");
    await openPos(page);
    await page.getByRole("radio", { name: "Takeaway" }).click();
    await addSimpleItem(page, "Cold Coffee");
    const firstCreated = page.waitForResponse((r) => isOrderCreate(r.request()));
    await page.getByRole("button", { name: "Send to kitchen" }).click();
    const fromId = ((await (await firstCreated).json()) as { data: { id: string } }).data.id;
    await page.getByRole("toolbar", { name: "Order actions" }).getByRole("button", { name: "Close" }).click();

    await page.getByRole("radio", { name: "Takeaway" }).click();
    await addSimpleItem(page, "Masala Chai");
    const created = page.waitForResponse((r) => isOrderCreate(r.request()));
    await page.getByRole("button", { name: "Send to kitchen" }).click();
    const orderId = ((await (await created).json()) as { data: { id: string } }).data.id;

    // Merge the Cold Coffee bill into this one.
    await page.getByRole("toolbar", { name: "Bill actions" }).getByRole("button", { name: "Merge bills" }).click();
    const merge = page.getByRole("dialog", { name: "Merge bills" });
    await merge.getByRole("radiogroup", { name: "Bill to merge in" }).getByRole("radio").filter({ hasText: `#${fromId.slice(-6).toUpperCase()}` }).click();
    const merged = page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname === `/api/orders/${orderId}/merge`);
    await merge.getByRole("button", { name: "Merge into this bill" }).click();
    expect((await merged).status()).toBeLessThan(300);
    expect(Number((await order(page.request, orderId)).total)).toBe(210); // 168 + 42
    expect((await order(page.request, fromId)).status).toBe("CANCELLED");

    await page.getByRole("toolbar", { name: "Bill actions" }).getByRole("button", { name: "Equal shares" }).click();
    const dlg = page.getByRole("dialog", { name: "Take payment" });
    await expect(dlg.getByTestId("next-share")).toContainText("Share 1 of 2");
    const first = page.waitForResponse((r) => isPaymentCreate(r.request()));
    await dlg.getByRole("button", { name: "Charge ₹105.00 · Share 1 of 2" }).click();
    const firstId = ((await (await first).json()) as { data: { id: string } }).data.id;
    await expect(dlg.getByTestId("next-share")).toContainText("Share 2 of 2");
    // A part payment consumes nothing yet (stock is used once, when the bill is paid in full).
    expect(await ledgerForOrder(mgr, outlet.id, milk.id, orderId)).toHaveLength(0);

    // The acknowledgment prints from the browser (window.print counted, no physical printer).
    const ackContext = await browser.newContext({ storageState: statePath("cashier") });
    const ackPage = await ackContext.newPage();
    await ackPage.addInitScript(() => {
      (window as unknown as { __prints: number }).__prints = 0;
      window.print = () => {
        (window as unknown as { __prints: number }).__prints++;
      };
    });
    await ackPage.goto(`/pos/payment/${firstId}`);
    await expect(ackPage.getByRole("article", { name: /Payment acknowledgment/ }).getByTestId("ack-state")).toHaveText("Part payment · bill not settled");
    await ackPage.getByRole("button", { name: "Print acknowledgment" }).click();
    expect(await ackPage.evaluate(() => (window as unknown as { __prints: number }).__prints)).toBe(1);
    await ackContext.close();

    await dlg.getByRole("radio", { name: "Card" }).click();
    await dlg.getByRole("button", { name: "Charge ₹105.00 · Share 2 of 2" }).click();
    await expect(dlg.getByText("Paid in full")).toBeVisible();
    expect((await order(page.request, orderId)).status).toBe("PAID");
    // 0.2 l for the Cold Coffee (merged in) + 0.1 l for the chai, consumed once, all on the surviving bill.
    await expect.poll(async () => (await ledgerForOrder(mgr, outlet.id, milk.id, orderId)).reduce((s, r) => s + Number(r.qty), 0)).toBeCloseTo(-0.3, 5);
    expect(await ledgerForOrder(mgr, outlet.id, milk.id, fromId)).toHaveLength(0);
    await mgr.dispose();
  });

  test("SPLIT-003 a share started before a restart is confirmed after it, never charged again", async ({ page }) => {
    await openPos(page);
    await page.getByRole("radio", { name: "Takeaway" }).click();
    await addSimpleItem(page, "Masala Chai");
    await addSimpleItem(page, "Masala Chai");
    const created = page.waitForResponse((r) => isOrderCreate(r.request()));
    await page.getByRole("button", { name: "Send to kitchen" }).click();
    const orderId = ((await (await created).json()) as { data: { id: string } }).data.id;
    expect(Number((await order(page.request, orderId)).total)).toBe(84);

    // The till created Share 1 of 2 and then stopped before the cashier confirmed it.
    const started = await apiCall<{ id: string; status: string }>(page.request, "POST", "/api/payments", { orderId, method: "CASH", amount: 42, share: { index: 1, count: 2 } }, { "Idempotency-Key": `e2e-restart-${Date.now()}` });
    expect(started.status).toBeLessThan(300);
    expect(started.body!.data.status).toBe("PENDING");

    await page.reload();
    await openPos(page);
    await page.getByRole("button", { name: /^Open orders/ }).click();
    await page.getByRole("dialog", { name: "Open orders" }).getByRole("button", { name: new RegExp(`#${orderId.slice(-6).toUpperCase()}`) }).first().click();
    await page.getByRole("toolbar", { name: "Bill actions" }).getByRole("button", { name: "Equal shares" }).click();
    const dlg = page.getByRole("dialog", { name: "Take payment" });
    const alert = dlg.getByRole("alert");
    await expect(alert).toContainText(/started but not confirmed/);
    await expect(alert).toContainText("Share 1 of 2");
    await expect(dlg.getByRole("button", { name: /^Charge/ })).toBeDisabled();
    await alert.getByRole("button", { name: "Received — confirm" }).click();
    await expect(dlg.getByTestId("next-share")).toContainText("Share 2 of 2");
    await dlg.getByRole("button", { name: "Charge ₹42.00 · Share 2 of 2" }).click();
    await expect(dlg.getByText("Paid in full")).toBeVisible();

    const paid = await apiData<{ status: string; payments: Array<{ id: string; status: string; shareIndex: number | null }> }>(page.request, `/api/orders/${orderId}`);
    expect(paid.status).toBe("PAID");
    expect(paid.payments).toHaveLength(2); // the started one, confirmed, and the second share: nothing charged twice
    expect(paid.payments.map((p) => [p.status, p.shareIndex]).sort()).toEqual([["SUCCESS", 1], ["SUCCESS", 2]]);
    expect(paid.payments.some((p) => p.id === started.body!.data.id)).toBe(true);
  });
});
