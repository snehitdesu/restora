import { test, expect } from "@playwright/test";
import { statePath, confirmPasswordIfPrompted, apiCall, outletByCode, CENTRAL } from "./helpers";

/**
 * V6 increment 8: the bill / receipt template editor through the real UI (hosted build).
 *
 *   TEMPLATE-001 the Owner adds a header line and hides the phone on the 80 mm template: the preview (drawn by the same
 *                renderer as the printer) shows it at once; saving asks for the password and creates version 1, listed
 *                as active; a second save creates version 2 and keeps version 1.
 *   TEMPLATE-002 the Manager cannot open the editor (no settings.receipts) and the API refuses a save.
 */
const RUN = Date.now().toString(36);

test.describe.serial("receipt templates (increment 8)", () => {
  test("TEMPLATE-001 edit, preview, save as versions", async ({ browser }) => {
    const ctx = await browser.newContext({ storageState: statePath("owner"), viewport: { width: 1440, height: 1000 } });
    const page = await ctx.newPage();
    await page.goto("/settings/receipts");
    await expect(page.getByRole("heading", { name: "Receipt templates" })).toBeVisible();
    await expect(page.getByRole("tab", { name: "80 mm roll" })).toHaveAttribute("aria-selected", "true");
    const preview = page.frameLocator('iframe[title="Receipt preview"]');
    await expect(preview.getByText("Thank you!")).toBeVisible();

    await page.getByLabel("Header lines").fill(`Pure vegetarian ${RUN}`);
    await page.getByLabel("Outlet phone").uncheck();
    await expect(preview.getByText(`Pure vegetarian ${RUN}`)).toBeVisible();
    await expect(preview.getByText(/^Ph /)).toHaveCount(0);

    await page.getByRole("button", { name: "Save as new version" }).click();
    const versions = page.getByRole("table", { name: "Template versions" });
    await confirmPasswordIfPrompted(page, versions.getByRole("row").filter({ hasText: `Pure vegetarian ${RUN}` }));
    await expect(versions.getByRole("row").filter({ hasText: `Pure vegetarian ${RUN}` })).toContainText("Active");

    await page.getByLabel("Footer lines").fill(`Visit again ${RUN}`);
    await page.getByRole("button", { name: "Save as new version" }).click();
    await confirmPasswordIfPrompted(page, versions.getByRole("row").filter({ hasText: `Visit again ${RUN}` }));
    await expect(versions.getByRole("row").filter({ hasText: `Visit again ${RUN}` })).toContainText("Active");
    await expect(versions.getByRole("row").filter({ hasText: `Pure vegetarian ${RUN}` }).filter({ hasNotText: `Visit again ${RUN}` })).toHaveCount(1);
    await ctx.close();
  });

  test("TEMPLATE-002 the Manager has no template editor", async ({ browser }) => {
    const ctx = await browser.newContext({ storageState: statePath("manager"), viewport: { width: 1280, height: 900 } });
    const page = await ctx.newPage();
    await page.goto("/settings/receipts");
    await expect(page.getByRole("heading", { name: "Not available" })).toBeVisible();
    const outlet = await outletByCode(page.request, CENTRAL);
    const r = await apiCall(page.request, "POST", "/api/print/templates", { outletId: outlet.id, format: "80", config: {} });
    expect(r.status).toBe(403);
    await ctx.close();
  });
});
