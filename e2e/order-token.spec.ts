/**
 * TOKEN-001 (V6 increment 2): the customer token in the browser, on the real build. The cashier sends a takeaway
 * order; the token appears in the toast, the open-orders list, on the bill and on the kitchen display, and the Manager
 * finds the order by it from the search box. Rules: docs/v6/ORDER_TOKEN_NUMBERING_SPECIFICATION.md.
 */
import { test, expect, type Request } from "@playwright/test";
import { statePath, openPos, addSimpleItem, setOrderType, toast, order, sessionFor, kdsColumn } from "./helpers";

test.use({ storageState: statePath("cashier") });

const isOrderCreate = (r: Request) => r.method() === "POST" && new URL(r.url()).pathname === "/api/orders";

test("TOKEN-001 a sent order shows its token on the POS, the bill, the KDS and in search", async ({ page, browser }) => {
  await openPos(page);
  await setOrderType(page, "Takeaway");
  await addSimpleItem(page, "Cola");
  const created = page.waitForResponse((r) => isOrderCreate(r.request()));
  await page.getByRole("button", { name: "Send to kitchen" }).click();
  const id = ((await (await created).json()) as { data: { id: string } }).data.id;
  const ref = id.slice(-6).toUpperCase();
  const o = (await order(page.request, id)) as unknown as { token: string | null; tokenNo: number | null };
  expect(o.token).toBeTruthy();
  expect(o.tokenNo).toBeGreaterThan(0);
  const token = o.token!;

  await expect(toast(page, `Token ${token} · Order #${ref} sent to kitchen`)).toBeVisible();

  // Open orders: the token next to the reference.
  await page.getByRole("button", { name: /^Open orders/ }).click();
  const dialog = page.getByRole("dialog", { name: "Open orders" });
  const row = dialog.getByRole("listitem").filter({ hasText: `#${ref}` });
  await expect(row.getByTestId("order-token")).toHaveText(`Token ${token}`);
  await expect(row.getByRole("link", { name: `Bill for order ${ref}, token ${token}` })).toBeVisible();

  // The bill.
  await page.goto(`/pos/bill/${id}`);
  await expect(page.getByTestId("bill-token")).toHaveText(`Token ${token}`);

  // The kitchen display: the ticket card leads with the token.
  const kitchen = await sessionFor(browser, "kitchen");
  await kitchen.page.goto("/kitchen");
  // The ticket keeps its accessible name ("KOT n, Takeaway"); the token is its first line and its description.
  const ticket = kdsColumn(kitchen.page, "New").getByRole("article").filter({ has: kitchen.page.getByTestId("kot-token").filter({ hasText: new RegExp(`^Token ${token}$`) }) }).filter({ hasText: "Cola" });
  await expect(ticket).toHaveCount(1);
  await expect(ticket).toHaveAccessibleDescription(`Token ${token}`);
  await kitchen.context.close();

  // The Manager finds it from the search box by "token N".
  const manager = await sessionFor(browser, "manager");
  await manager.page.goto("/dashboard");
  const dlg = manager.page.getByRole("dialog", { name: "Search" });
  await expect(async () => {
    await manager.page.keyboard.press("Control+k");
    await expect(dlg).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 15_000 });
  await dlg.getByRole("combobox").fill(`token ${token}`);
  await expect(dlg.getByRole("group", { name: "Orders" }).getByRole("option", { name: new RegExp(`Token ${token} · Order #${ref}`) })).toBeVisible();
  await manager.context.close();
});
