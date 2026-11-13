import { test, expect } from "@playwright/test";
import { statePath, e2eDb } from "./helpers";

/**
 * V6 increment 12 (B-17): every detail screen given an id that does not exist, or that belongs to another restaurant,
 * shows the same "Not found" state: never "Something went wrong", never an empty frame, never another restaurant's data,
 * and the answer is the same for a made-up id and a foreign one (existence is not revealed).
 *
 *   NOTFOUND-001 back-office detail routes, as the Owner (who may open every one of them)
 *   NOTFOUND-002 a real record of another organization answers exactly like a made-up id
 */
const DETAIL_ROUTES = [
  "/customers/{id}",
  "/customers/campaigns/{id}",
  "/inventory/counts/{id}",
  "/inventory/issues/{id}",
  "/inventory/production/{id}",
  "/inventory/stock/{id}",
  "/inventory/transfers/{id}",
  "/inventory/wastage/{id}",
  "/master/materials/{id}",
  "/master/vendors/{id}",
  "/menu/items/{id}",
  "/procurement/bills/{id}",
  "/procurement/grns/{id}",
  "/procurement/indents/{id}",
  "/procurement/purchase-orders/{id}",
  "/procurement/rfqs/{id}",
  "/recipes/{id}",
];

test.describe("not-found handling (B-17)", () => {
  test.use({ storageState: statePath("owner") });

  test("NOTFOUND-001 every back-office detail route shows Not found for an unknown id", async ({ page }) => {
    const wrong: string[] = [];
    for (const route of DETAIL_ROUTES) {
      const path = route.replace("{id}", "cm0doesnotexist000000000");
      await page.goto(path);
      const state = page.getByRole("alert").filter({ hasText: "Not found" });
      try {
        await expect(state).toBeVisible({ timeout: 15_000 });
        await expect(page.getByText("Something went wrong")).toHaveCount(0);
      } catch {
        wrong.push(`${path}: ${(await page.locator("main").innerText().catch(() => "")).slice(0, 160).replace(/\s+/g, " ")}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  test("NOTFOUND-002 another organization's real record answers exactly like a made-up id", async ({ page }) => {
    const db = await e2eDb();
    try {
      const org = await db.organization.create({ data: { name: `Other restaurant ${Date.now().toString(36)}` } });
      const vendor = await db.vendor.create({ data: { organizationId: org.id, name: "Foreign vendor", status: "ACTIVE" } as never });
      await page.goto(`/master/vendors/${vendor.id}`);
      await expect(page.getByRole("alert").filter({ hasText: "Not found" })).toBeVisible();
      await expect(page.getByText("Foreign vendor")).toHaveCount(0);
      const foreign = (await page.getByRole("alert").filter({ hasText: "Not found" }).innerText()).trim();
      await page.goto("/master/vendors/cm0doesnotexist000000000");
      const madeUp = (await page.getByRole("alert").filter({ hasText: "Not found" }).innerText()).trim();
      expect(foreign).toBe(madeUp);
    } finally {
      await db.$disconnect();
    }
  });
});
