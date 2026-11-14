import { test, expect } from "@playwright/test";
import { statePath, apiData, apiCall, outletByCode, materialByName, CENTRAL } from "./helpers";

/**
 * V6 increment 11: the indent workflow on its own screen, which had only been tested through the approval queue.
 *   INDENT-001 the Manager opens a draft indent, submits it and approves it on the indent page; the status follows on
 *              the server, the lines are unchanged, and a cancelled indent offers no further step.
 * Synthetic quantities on the demo material "Cashew".
 */
test.use({ storageState: statePath("manager") });

async function draft(page: import("@playwright/test").Page) {
  const central = await outletByCode(page.request, CENTRAL);
  const cashew = await materialByName(page.request, "Cashew");
  const r = await apiCall<{ id: string; number: string }>(page.request, "POST", "/api/procurement/indents", { outletId: central.id, lines: [{ materialId: cashew.id, qty: 2 }] });
  expect(r.status, JSON.stringify(r.body?.error)).toBe(200);
  return r.body!.data;
}
const statusOf = async (page: import("@playwright/test").Page, id: string) => (await apiData<{ status: string; lines: Array<{ qty: string | number }> }>(page.request, `/api/procurement/indents/${id}`));

test("INDENT-001 draft → submitted → approved on the indent page", async ({ page }) => {
  const ind = await draft(page);
  await page.goto(`/procurement/indents/${ind.id}`);
  await expect(page.getByRole("heading", { name: `Indent ${ind.number}` })).toBeVisible();
  await expect(page.getByRole("table", { name: "Indent lines" })).toContainText("Cashew");

  await page.getByRole("button", { name: "Submit", exact: true }).click();
  await expect.poll(async () => (await statusOf(page, ind.id)).status).toBe("SUBMITTED");
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await expect.poll(async () => (await statusOf(page, ind.id)).status).toBe("APPROVED");
  const after = await statusOf(page, ind.id);
  expect(after.lines.map((l) => Number(l.qty))).toEqual([2]);
});

test("INDENT-002 a cancelled draft offers no further step", async ({ page }) => {
  const ind = await draft(page);
  await page.goto(`/procurement/indents/${ind.id}`);
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  const dlg = page.getByRole("dialog");
  await dlg.getByRole("button", { name: /Cancel indent|Confirm/ }).click();
  await expect.poll(async () => (await statusOf(page, ind.id)).status).toBe("CANCELLED");
  await page.reload();
  await expect(page.getByRole("button", { name: /^(Submit|Approve|Close)$/ })).toHaveCount(0);
});
