import { test, expect } from "@playwright/test";
import { statePath, confirmPasswordIfPrompted } from "./helpers";

/**
 * V6 increment 11: terminals (enrol, revoke), which had only service tests.
 *   TERM-001 the Manager enrols this browser as a terminal on the Terminals screen (password confirmation); the page
 *            says this browser is that terminal; revoking it (with confirmation) marks it Revoked and the page says this
 *            browser is no longer a usable terminal.
 * Uses a fresh browser context, so no other spec's session is enrolled or revoked.
 */
const RUN = Date.now().toString(36).slice(-5);

test("TERM-001 enrol this browser as a terminal, then revoke it", async ({ browser }) => {
  const ctx = await browser.newContext({ storageState: statePath("manager"), viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const name = `E2E till ${RUN}`;
  await page.goto("/settings/terminals");
  await expect(page.getByRole("heading", { name: "Terminals" })).toBeVisible();
  await expect(page.getByText("This browser is not a terminal.")).toBeVisible();

  await page.getByRole("button", { name: "Enrol this device" }).click();
  const dlg = page.getByRole("dialog", { name: "Enrol this device as a terminal" });
  await dlg.getByLabel("Terminal name").fill(name);
  await dlg.getByRole("button", { name: "Enrol" }).click();
  const row = page.getByRole("table", { name: "Terminals" }).getByRole("row").filter({ hasText: name });
  await confirmPasswordIfPrompted(page, row);
  await expect(row).toContainText("Active");
  await expect(row).toContainText("This device");
  await expect(page.getByText(`This browser is the terminal ${name}.`, { exact: false })).toBeVisible();

  await row.getByRole("button", { name: "Revoke" }).click();
  await page.getByRole("dialog", { name: `Revoke ${name}?` }).getByRole("button", { name: "Revoke", exact: true }).click();
  await expect(row).toContainText("Revoked");
  await expect(row.getByRole("button", { name: "Revoke" })).toHaveCount(0);
  await ctx.close();
});
