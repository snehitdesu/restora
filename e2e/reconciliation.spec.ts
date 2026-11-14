import { test, expect } from "@playwright/test";
import { statePath, apiData, apiCall, outletByCode, CENTRAL } from "./helpers";

/**
 * V6 increment 11: daily and vendor reconciliation driven on screen (until now reconciliation service tests only).
 *   RECON-001 today's daily payments reconciliation (completed by the seed) is shown read-only with the server's
 *             lines; an earlier day that has none shows "No ... reconciliation yet" and an empty counting form
 *             rather than an empty record with a Complete button (the client defect fixed with this spec). Saving a
 *             draft with a difference cannot be driven here: the seed has payments only today and today is locked;
 *             it is covered by tests/domain/finance.test.ts and tests/api/group3-routes.test.ts
 *   RECON-002 an on-account vendor payment of this run is flagged as not allocated to a bill when the Owner runs the
 *             vendor payments reconciliation for today; the screen lists every line the server produced
 */
test.use({ storageState: statePath("owner") });
const RUN = Date.now().toString(36).slice(-5).toUpperCase();
type Recon = { id: string; status: string; lines: Array<{ method: string; expected: string | number; actual: string | number; difference: string | number; note: string | null }> };
const IST_TODAY = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
const rupees = (n: number) => `${n < 0 ? "-" : ""}₹${Math.abs(n).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

test("RECON-001 daily payments: today's completed count is read-only and matches the server; a day without one says so", async ({ page }) => {
  const outlet = await outletByCode(page.request, CENTRAL);
  const today = IST_TODAY();
  const held = await apiData<Recon>(page.request, `/api/finance/reconciliations/one?outletId=${outlet.id}&businessDate=${today}&kind=PAYMENTS`);
  expect(held.status).toBe("COMPLETED");

  await page.goto("/finance/reconciliation");
  await expect(page.getByRole("heading", { name: "Reconciliation", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { level: 2, name: /^Payments · \d/ })).toBeVisible();
  const lines = page.getByRole("table", { name: "Reconciliation lines" });
  await expect(lines.getByRole("row")).toHaveCount(held.lines.length + 1);
  const cash = held.lines.find((l) => l.method === "CASH")!;
  const cashRow = lines.getByRole("row").filter({ hasText: /^Cash/ });
  await expect(cashRow.getByRole("cell").nth(1)).toHaveText(rupees(Number(cash.expected)));
  await expect(cashRow.getByRole("cell").nth(3)).toHaveText(rupees(Number(cash.difference)));
  // Locked: no counting form and no Complete button.
  await expect(page.getByRole("button", { name: "Save draft" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Complete", exact: true })).toHaveCount(0);

  // A day with no reconciliation shows "none yet" and an empty counting form, not an empty record.
  // Other specs close or count recent days, so look back for one that really has none.
  let empty = "";
  for (let back = 1; back <= 60 && !empty; back++) {
    const d = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date(Date.now() - back * 86400000));
    if ((await apiData<Recon | null>(page.request, `/api/finance/reconciliations/one?outletId=${outlet.id}&businessDate=${d}&kind=PAYMENTS`)) === null) empty = d;
  }
  expect(empty, "a recent day without a payments reconciliation").not.toBe("");
  await page.getByRole("textbox", { name: "Business date" }).fill(empty);
  await expect(page.getByText(/^No (daily )?payments reconciliation for /)).toBeVisible();
  await expect(page.getByRole("table", { name: "Reconciliation lines" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Complete", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Save draft" })).toBeVisible();
});

test("RECON-002 vendor reconciliation flags an unallocated vendor payment", async ({ page }) => {
  const outlet = await outletByCode(page.request, CENTRAL);
  const vendors = await apiData<{ items: Array<{ id: string; active: boolean }> }>(page.request, "/api/master/vendors?take=200");
  const paid = await apiCall<{ id: string }>(page.request, "POST", "/api/procurement/vendor-payments",
    { outletId: outlet.id, vendorId: vendors.items.find((v) => v.active)!.id, amount: 77.7, method: "BANK", reference: `RECON-${RUN}` }, { "idempotency-key": `e2e-recon-vpay-${RUN}` });
  expect(paid.status, JSON.stringify(paid.body?.error)).toBe(200);
  const paymentId = paid.body!.data.id;

  await page.goto("/finance/reconciliation");
  await page.locator("#filter-kind").selectOption("VENDOR");
  await expect(page.getByText(/^No vendor reconciliation for /).or(page.getByRole("heading", { level: 2, name: /^Vendor · \d/ }))).toBeVisible();
  await page.getByRole("button", { name: /^(Run|Re-run) vendor reconciliation$/ }).click();
  await expect(page.getByText("Reconciliation run")).toBeVisible();
  await expect(page.getByRole("heading", { level: 2, name: /^Vendor · \d/ })).toBeVisible();

  const held = await apiData<Recon>(page.request, `/api/finance/reconciliations/one?outletId=${outlet.id}&businessDate=${IST_TODAY()}&kind=VENDOR`);
  const mine = held.lines.find((x) => x.method === `vpay:${paymentId}`)!;
  expect(mine.note).toBe("UNPROCESSED:not allocated to a bill");
  const table = page.getByRole("table", { name: "Reconciliation lines" });
  await expect(table.getByRole("row")).toHaveCount(held.lines.length + 1);
  const row = table.getByRole("row").filter({ hasText: "₹77.70" }).filter({ hasText: "not allocated to a bill" });
  await expect(row.first()).toBeVisible();
  await expect(table.getByRole("row").filter({ hasText: /^Total/ })).toContainText("SUMMARY:");
});
