import { test, expect } from "@playwright/test";
import { statePath, apiData, outletByCode, CENTRAL, confirmPasswordIfPrompted } from "./helpers";

/**
 * V6 increment 11: vendor payments, dues and payables aging driven on screen (until now `finance-routes` API only).
 *   VENDOR-PAY-001 the Owner records an on-account payment to a vendor on the Vendor payments screen; it is listed with
 *                  its reference and amount, and the server holds exactly that payment
 *   VENDOR-PAY-002 the Vendor dues and Vendor payables aging reports open for the Owner; every vendor the dues API says
 *                  is owed money appears in the dues report
 * The vendor statement is an API (`/api/finance/vendor-statement`) with no screen of its own; it is covered by
 * tests/api/finance-routes.test.ts.
 */
test.use({ storageState: statePath("owner") });
const RUN = Date.now().toString(36).slice(-5).toUpperCase();
type Payment = { id: string; vendorId: string; amount: string | number; reference: string | null; billId: string | null };

test("VENDOR-PAY-001 an on-account vendor payment recorded on screen", async ({ page }) => {
  const outlet = await outletByCode(page.request, CENTRAL);
  const vendors = await apiData<{ items: Array<{ id: string; name: string; active: boolean }> }>(page.request, "/api/master/vendors?take=200");
  const vendor = vendors.items.find((v) => v.active)!;
  const reference = `UTR-${RUN}`;

  await page.goto("/procurement/payments");
  await expect(page.getByRole("heading", { name: "Vendor payments" })).toBeVisible();
  await page.getByRole("button", { name: "Record payment" }).first().click();
  const dlg = page.getByRole("dialog", { name: "Record vendor payment" });
  await dlg.getByLabel(/^Vendor/).selectOption({ label: vendor.name });
  await dlg.getByLabel(/^Amount/).fill("123.45");
  await dlg.getByLabel(/^Reference/).fill(reference);
  await dlg.getByRole("button", { name: "Record payment" }).click();
  const row = page.getByRole("table", { name: "Vendor payments" }).getByRole("row").filter({ hasText: reference });
  await confirmPasswordIfPrompted(page, row);
  await expect(row).toContainText("₹123.45");
  await expect(row).toContainText(vendor.name);
  await expect(row).toContainText("On account");

  const listed = await apiData<{ items: Payment[] } | Payment[]>(page.request, `/api/procurement/vendor-payments?outletId=${outlet.id}&take=100`);
  const items = Array.isArray(listed) ? listed : listed.items;
  const mine = items.filter((p) => p.reference === reference);
  expect(mine).toHaveLength(1);
  expect(mine[0]).toMatchObject({ vendorId: vendor.id, billId: null });
  expect(Number(mine[0].amount)).toBeCloseTo(123.45, 2);
});

test("VENDOR-PAY-002 the dues and payables-aging reports open and agree with the dues API", async ({ page }) => {
  const outlet = await outletByCode(page.request, CENTRAL);
  const dues = await apiData<Array<{ vendorName: string; due: number | string }>>(page.request, `/api/finance/vendor-dues?outletId=${outlet.id}`);
  const owed = dues.filter((d) => Number(d.due) > 0).map((d) => d.vendorName);

  await page.goto("/reports");
  await page.getByLabel("Report").selectOption({ label: "Vendor dues" });
  const duesTable = page.getByRole("table", { name: "Vendor dues", exact: true });
  await expect(duesTable.or(page.getByText("No rows for this period")).first()).toBeVisible();
  for (const name of owed) await expect(duesTable).toContainText(name);

  await page.getByLabel("Report").selectOption({ label: "Vendor payables aging" });
  const aging = page.getByRole("table", { name: "Vendor payables aging", exact: true });
  await expect(aging.or(page.getByText("No rows for this period")).first()).toBeVisible();
  await expect(page.getByText("Something went wrong")).toHaveCount(0);
});
