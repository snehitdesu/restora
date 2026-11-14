import { test, expect } from "@playwright/test";
import { statePath, apiData } from "./helpers";

/**
 * V6 increment 11: customer segments driven on screen (until now `segmentFor` unit tests and the API only).
 *   SEGMENT-001 the Owner opens Customer segments: the page shows exactly the customers and segments the server
 *               computed for that page, the counts per segment agree, and the Segment filter narrows the table to
 *               one segment; clicking a customer opens their profile
 */
test.use({ storageState: statePath("owner") });
type Row = { customerId: string; name: string; segment: string; orders: number };
const LABEL: Record<string, string> = { NEW: "New", RETURNING: "Returning", VIP: "Vip", INACTIVE: "Inactive" };

test("SEGMENT-001 the segments page agrees with the server and filters by segment", async ({ page }) => {
  const api = await apiData<{ items: Row[] }>(page.request, "/api/customers/segments?take=100");
  expect(api.items.length).toBeGreaterThan(0);

  await page.goto("/customers/segments");
  await expect(page.getByRole("heading", { name: "Customer segments" })).toBeVisible();
  const table = page.getByRole("table", { name: "Customer segments" });
  await expect(table.getByRole("row")).toHaveCount(api.items.length + 1);
  for (const r of api.items.slice(0, 10)) {
    await expect(table.getByRole("row").filter({ hasText: r.name }).first()).toContainText(new RegExp(LABEL[r.segment], "i"));
  }

  // Filter to the most common segment: only its rows remain.
  const counts = new Map<string, number>();
  for (const r of api.items) counts.set(r.segment, (counts.get(r.segment) ?? 0) + 1);
  const [top, n] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  await page.locator("#filter-segment").selectOption(top);
  await expect(table.getByRole("row")).toHaveCount(n + 1);
  for (const other of Object.keys(LABEL).filter((s) => s !== top)) {
    await expect(table.getByText(new RegExp(`^${LABEL[other]}$`, "i"))).toHaveCount(0);
  }

  const first = api.items.find((r) => r.segment === top)!;
  await table.getByRole("row").filter({ hasText: first.name }).first().click();
  await expect(page).toHaveURL(new RegExp(`/customers/${first.customerId}$`));
  await expect(page.getByRole("heading", { name: first.name })).toBeVisible();
});
