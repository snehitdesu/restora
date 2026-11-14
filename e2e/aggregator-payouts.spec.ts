import { test, expect } from "@playwright/test";
import { statePath, apiData, outletByCode, confirmPasswordIfPrompted, CENTRAL } from "./helpers";

/**
 * V6 increment 11: aggregator payout statements driven on screen (until now `aggregator-finance` service tests only).
 * No platform is seeded, so the Owner adds one (named for this run, 20% commission) on the Platforms tab first.
 *   AGG-PAY-001 a pasted statement with a line that does not add up is refused with the problem shown; the corrected
 *               statement imports; it is listed with its line count and net paid; "Check" flags both lines as orders
 *               the restaurant never received, as the server does
 */
test.use({ storageState: statePath("owner") });
const RUN = Date.now().toString(36).slice(-5).toUpperCase();
const PLATFORM = `QAPLAT${RUN}`;
const REF = `PAYOUT-${RUN}`;
const HEADER = "order_id,settled_at,gross,commission,penalty,ad_spend,other_deductions,net_paid";

test("AGG-PAY-001 a payout statement is validated, imported and checked against orders", async ({ page }) => {
  const outlet = await outletByCode(page.request, CENTRAL);
  await page.goto("/finance/aggregators");
  await expect(page.getByRole("heading", { name: "Aggregators" })).toBeVisible();
  await page.getByRole("tab", { name: "Platforms" }).click();
  await page.getByRole("button", { name: "Add platform" }).click();
  const add = page.getByRole("dialog", { name: "Add a platform" });
  await add.getByLabel(/^Name/).fill(PLATFORM);
  await add.getByLabel(/^Commission %/).fill("20");
  await add.getByRole("button", { name: "Save" }).click();
  const platformRow = page.getByRole("table", { name: "Platforms" }).getByRole("row").filter({ hasText: new RegExp(PLATFORM, "i") });
  await confirmPasswordIfPrompted(page, platformRow);
  await expect(platformRow).toBeVisible();
  const platforms = await apiData<Array<{ id: string; name: string }>>(page.request, "/api/finance/aggregators");
  const platform = platforms.find((p) => p.name === PLATFORM)!;
  expect(platform).toBeTruthy();

  await page.getByRole("tab", { name: "Payout statements" }).click();
  await page.getByRole("button", { name: "Import statement" }).click();
  const dlg = page.getByRole("dialog", { name: "Import payout statement" });
  await dlg.getByLabel(/^Platform/).selectOption(platform.id);
  await dlg.getByLabel(/^Statement reference/).fill(REF);
  const csv = dlg.getByLabel(/^Statement lines/);
  // 500 - 100 = 400, not 390: refused before anything is sent.
  await csv.fill(`${HEADER}\nX-${RUN}-1,2026-11-10,500.00,100.00,0,0,0,390.00`);
  await dlg.getByRole("button", { name: "Import" }).click();
  await expect(dlg.getByRole("alert").first()).toBeVisible();
  await expect(dlg).toBeVisible();

  await csv.fill(`${HEADER}\nX-${RUN}-1,2026-11-10,500.00,100.00,0,0,0,400.00\nX-${RUN}-2,2026-11-10,300.00,60.00,10.00,0,0,230.00`);
  await dlg.getByRole("button", { name: "Import" }).click();
  await expect(page.getByText("Statement imported")).toBeVisible();
  const row = page.getByRole("table", { name: "Payout statements" }).getByRole("row").filter({ hasText: REF });
  await expect(row).toBeVisible();
  await expect(row.getByRole("cell").nth(2)).toHaveText("2");
  await expect(row).toContainText("₹630.00");

  await row.getByRole("button", { name: "Check" }).click();
  const lines = page.getByRole("table", { name: "Statement lines against orders" });
  await expect(lines.getByRole("row")).toHaveCount(3);
  for (const id of [`X-${RUN}-1`, `X-${RUN}-2`]) await expect(lines.getByRole("row").filter({ hasText: id })).toContainText(/Unknown order/i);
  const check = await apiData<{ rows: Array<{ externalId: string; verdict: string }> }>(page.request,
    `/api/finance/aggregators/reconcile?outletId=${outlet.id}&aggregatorId=${platform.id}&statementRef=${REF}`);
  expect(check.rows.map((r) => r.verdict)).toEqual(["UNKNOWN_ORDER", "UNKNOWN_ORDER"]);
});
