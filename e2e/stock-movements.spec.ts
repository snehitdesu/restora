/**
 * Stock documents that the 2026-11-13 audit found built but never driven on screen (feature matrix: UNVERIFIED):
 *
 *   COUNT-001 a stock count: the Store keeper creates it, starts it (book quantities frozen), enters a physical
 *             quantity (a negative one is refused by the server), saves, submits; the Store keeper cannot approve
 *             (no button, and the API refuses); the Manager approves; exactly one COUNT_ADJUSTMENT row of the variance
 *             is written and stock moves by it; the approved count stays read-only after a reload.
 *   TRANSFER-001 a transfer between outlets: only someone with access to both outlets may create one (the Central
 *             manager's dialog offers no destination; the Owner creates it); the Central manager dispatches it
 *             (TRANSFER_OUT, Central stock falls) and cannot receive it (that is the receiving outlet's job); the Jubilee
 *             manager receives with one damaged unit (receiving more than was dispatched is refused); only the good
 *             quantity arrives (TRANSFER_IN); the documents persist after a reload.
 *   ISSUE-001 an issue from the Store department to the Kitchen: the draft moves nothing; posting writes one ISSUE row
 *             out of the Store and one into the Kitchen at the same rate; the outlet's total stock is unchanged;
 *             posting twice changes nothing; issuing more than the Store holds is refused.
 *
 * Synthetic seed data only (e2e/prepare-db.ts). Every effect is read back through the real API.
 */
import { test, expect, type Browser, type Page, type APIRequestContext } from "@playwright/test";
import { statePath, outletByCode, materialByName, stockQty, apiData, apiCall, CENTRAL, PASSWORD } from "./helpers";

const RUN = Date.now().toString(36);
const JUBILEE = "HYDJUB";
type Movement = { id: string; txnType: string; qty: string | number; sourceId: string | null; sourceRef: string | null; departmentId?: string | null; rate?: string | number };

const statusBadge = (page: Page, status: string) => page.getByRole("heading", { level: 1 }).locator("..").getByText(status, { exact: true });
async function transition(page: Page, label: string, next: string, confirm?: string) {
  await page.getByRole("button", { name: label, exact: true }).click();
  if (confirm) await page.getByRole("dialog", { name: confirm }).getByRole("button", { name: "Confirm" }).click();
  await expect(statusBadge(page, next)).toBeVisible();
}
async function movementsOf(req: APIRequestContext, outletId: string, materialId: string, sourceId: string) {
  const rows = await apiData<Movement[]>(req, `/api/inventory/movements?outletId=${outletId}&materialId=${materialId}&take=500`);
  return rows.filter((r) => r.sourceId === sourceId);
}
/** A signed-in browser context for a seeded account that has no stored session (Store keeper, Jubilee manager). */
async function signedIn(browser: Browser, email: string) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, storageState: { cookies: [], origins: [] } });
  const page = await context.newPage();
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).not.toHaveURL(/\/login/);
  return { context, page };
}
const idFromUrl = (page: Page) => page.url().split("?")[0].split("/").pop()!;

test.describe.serial("stock documents", () => {
  test("COUNT-001 count, enter, submit; the Store keeper cannot approve; the Manager's approval posts the variance once", async ({ browser }) => {
    const store = await signedIn(browser, "store@demo.local");
    const manager = await browser.newContext({ storageState: statePath("manager"), viewport: { width: 1440, height: 900 } });
    const mp = await manager.newPage();
    try {
      const page = store.page;
      const outlet = await outletByCode(page.request, CENTRAL);
      const rice = await materialByName(page.request, "Basmati Rice");
      const before = await stockQty(page.request, outlet.id, rice.id);
      expect(before).toBeGreaterThan(3);

      await page.goto("/inventory/counts");
      await page.getByRole("button", { name: "New count" }).click();
      const dlg = page.getByRole("dialog", { name: "New stock count" });
      await dlg.getByRole("button", { name: "Create count" }).click();
      await expect(page).toHaveURL(/\/inventory\/counts\/[^/]+$/);
      const countId = idFromUrl(page);
      await expect(statusBadge(page, "Draft")).toBeVisible();

      await transition(page, "Start count", "Counting", "Start this count?");
      const field = page.getByLabel(new RegExp(`^Physical qty Basmati Rice`));
      await expect(field).toHaveValue(String(before));

      // The server refuses a negative quantity; nothing is saved.
      await field.fill("-1");
      await page.getByRole("button", { name: /^Save 1 entry$/ }).click();
      await expect(page.getByText("Physical quantity cannot be negative")).toBeVisible();

      const counted = Math.round((before - 2) * 1000) / 1000;
      await field.fill(String(counted));
      await page.getByRole("button", { name: /^Save 1 entry$/ }).click();
      await expect(page.getByRole("button", { name: /^Save\s+entries$/ })).toBeDisabled();
      // Saved on the server: a reload shows the counted quantity and the variance.
      await page.reload();
      await expect(page.getByLabel(new RegExp(`^Physical qty Basmati Rice`))).toHaveValue(String(counted));
      const row = page.getByRole("table", { name: "Count sheet" }).getByRole("row").filter({ hasText: "Basmati Rice" });
      await expect(row).toContainText("-2");

      await transition(page, "Submit for review", "Review");
      // Segregation of duties: the Store keeper may count but not approve.
      await expect(page.getByRole("button", { name: "Approve & post adjustments" })).toHaveCount(0);
      expect((await apiCall(page.request, "POST", `/api/inventory/counts/${countId}/approve`, {})).status).toBe(403);
      expect(await stockQty(page.request, outlet.id, rice.id)).toBeCloseTo(before, 5);

      await mp.goto(`/inventory/counts/${countId}`);
      await expect(statusBadge(mp, "Review")).toBeVisible();
      await transition(mp, "Approve & post adjustments", "Approved", "Approve this count?");

      const after = await stockQty(mp.request, outlet.id, rice.id);
      expect(after).toBeCloseTo(before - 2, 5);
      const rows = await movementsOf(mp.request, outlet.id, rice.id, countId);
      expect(rows.map((r) => r.txnType)).toEqual(["COUNT_ADJUSTMENT"]);
      expect(Number(rows[0].qty)).toBeCloseTo(-2, 5);
      // Only the counted material moved: every other line had no variance.
      const doc = await apiData<{ status: string; lines: Array<{ materialId: string; variance: string | number }> }>(mp.request, `/api/inventory/counts/${countId}`);
      expect(doc.status).toBe("APPROVED");
      expect(doc.lines.filter((l) => Number(l.variance) !== 0).map((l) => l.materialId)).toEqual([rice.id]);
      // Approving again is refused and posts nothing more.
      expect((await apiCall(mp.request, "POST", `/api/inventory/counts/${countId}/approve`, {})).status).toBeGreaterThanOrEqual(400);
      expect(await movementsOf(mp.request, outlet.id, rice.id, countId)).toHaveLength(1);

      await mp.reload();
      await expect(statusBadge(mp, "Approved")).toBeVisible();
      await expect(mp.getByLabel(/^Physical qty /)).toHaveCount(0); // read-only once approved
    } finally {
      await store.context.close();
      await manager.close();
    }
  });

  test("TRANSFER-001 Owner creates, Central dispatches, only Jubilee can receive, damaged goods do not arrive", async ({ browser }) => {
    const central = await browser.newContext({ storageState: statePath("manager"), viewport: { width: 1440, height: 900 } });
    const cp = await central.newPage();
    const ownerCtx = await browser.newContext({ storageState: statePath("owner"), viewport: { width: 1440, height: 900 } });
    const op = await ownerCtx.newPage();
    const jubilee = await signedIn(browser, "manager2@demo.local");
    try {
      const fromOutlet = await outletByCode(cp.request, CENTRAL);
      const toOutlet = await outletByCode(jubilee.page.request, JUBILEE);
      const rice = await materialByName(cp.request, "Basmati Rice");
      const centralBefore = await stockQty(cp.request, fromOutlet.id, rice.id);
      const jubileeBefore = await stockQty(jubilee.page.request, toOutlet.id, rice.id);

      // An outlet manager reaches no other outlet, so the dialog has no destination and says why.
      await cp.goto("/inventory/transfers");
      await cp.getByRole("button", { name: "New transfer" }).click();
      const mgrDlg = cp.getByRole("dialog", { name: "New stock transfer" });
      await expect(mgrDlg.getByText("You have access to no other outlet.")).toBeVisible();
      await expect(mgrDlg.getByLabel(/^To outlet/).locator("option")).toHaveCount(1); // only "Select outlet…"
      await mgrDlg.getByRole("button", { name: "Cancel" }).click();

      // The Owner, working at Central, creates it.
      await ownerCtx.addCookies([{ name: "aharos_outlet", value: fromOutlet.id, url: new URL(cp.url()).origin }]);
      await op.goto("/inventory/transfers");
      await op.getByRole("button", { name: "New transfer" }).click();
      const dlg = op.getByRole("dialog", { name: "New stock transfer" });
      await dlg.getByLabel(/^To outlet/).selectOption(toOutlet.id);
      await dlg.getByLabel("Notes").fill(`E2E transfer ${RUN}`);
      await dlg.getByLabel("Line 1 material").selectOption(rice.id);
      await dlg.getByLabel("Line 1 Qty").fill("3");
      await dlg.getByRole("button", { name: "Create transfer (draft)" }).click();
      await expect(op).toHaveURL(/\/inventory\/transfers\/[^/]+$/);
      const transferId = idFromUrl(op);
      await expect(statusBadge(op, "Draft")).toBeVisible();

      // The Central manager dispatches it.
      await cp.goto(`/inventory/transfers/${transferId}`);
      await expect(statusBadge(cp, "Draft")).toBeVisible();
      expect(await stockQty(cp.request, fromOutlet.id, rice.id)).toBeCloseTo(centralBefore, 5); // a draft moves nothing

      await cp.getByRole("button", { name: "Dispatch" }).click();
      const dispatch = cp.getByRole("dialog", { name: /^Dispatch / });
      await expect(dispatch.getByLabel(/^Dispatch qty Basmati Rice/)).toHaveValue("3");
      await dispatch.getByRole("button", { name: "Dispatch", exact: true }).click();
      await expect(statusBadge(cp, "Dispatched")).toBeVisible();
      await expect(cp.getByText("Receiving happens at Hyderabad Jubilee Hills (HYDJUB) — someone who works there receives it.")).toBeVisible();
      expect(await stockQty(cp.request, fromOutlet.id, rice.id)).toBeCloseTo(centralBefore - 3, 5);
      const out = await movementsOf(cp.request, fromOutlet.id, rice.id, transferId);
      expect(out.map((r) => r.txnType)).toEqual(["TRANSFER_OUT"]);
      expect(Number(out[0].qty)).toBeCloseTo(-3, 5);

      // The sending outlet's manager has no authority at the receiving outlet.
      await expect(cp.getByRole("button", { name: "Receive" })).toHaveCount(0);
      expect((await apiCall(cp.request, "POST", `/api/inventory/transfers/${transferId}/receive`, {})).status).toBe(403);

      const jp = jubilee.page;
      await jp.goto(`/inventory/transfers/${transferId}`);
      await expect(statusBadge(jp, "Dispatched")).toBeVisible();
      await jp.getByRole("button", { name: "Receive" }).click();
      const receive = jp.getByRole("dialog", { name: /^Receive / });
      // More than was dispatched is refused by the server, and nothing is received.
      await receive.getByLabel(/^Received qty Basmati Rice/).fill("4");
      await receive.getByRole("button", { name: "Receive", exact: true }).click();
      await expect(receive.getByText(/Cannot receive more than was dispatched/)).toBeVisible();
      expect(await stockQty(jp.request, toOutlet.id, rice.id)).toBeCloseTo(jubileeBefore, 5);

      await receive.getByLabel(/^Received qty Basmati Rice/).fill("3");
      await receive.getByLabel(/^Damaged qty Basmati Rice/).fill("1");
      await receive.getByRole("button", { name: "Receive", exact: true }).click();
      await expect(statusBadge(jp, "Received")).toBeVisible();
      expect(await stockQty(jp.request, toOutlet.id, rice.id)).toBeCloseTo(jubileeBefore + 2, 5);
      const inn = await movementsOf(jp.request, toOutlet.id, rice.id, transferId);
      expect(inn.map((r) => r.txnType)).toEqual(["TRANSFER_IN"]);
      expect(Number(inn[0].qty)).toBeCloseTo(2, 5);
      // The goods travel at the rate the sender booked them out at.
      if (out[0].rate !== undefined && inn[0].rate !== undefined) expect(Number(inn[0].rate)).toBeCloseTo(Number(out[0].rate), 4);

      await jp.reload();
      const line = jp.getByRole("table", { name: "Transfer lines" }).getByRole("row").filter({ hasText: "Basmati Rice" });
      await expect(line).toContainText("3"); // dispatched and received
      await expect(line).toContainText("1"); // damaged
      // Receiving twice is refused; stock does not move again.
      expect((await apiCall(jp.request, "POST", `/api/inventory/transfers/${transferId}/receive`, {})).status).toBeGreaterThanOrEqual(400);
      expect(await stockQty(jp.request, toOutlet.id, rice.id)).toBeCloseTo(jubileeBefore + 2, 5);
    } finally {
      await central.close();
      await ownerCtx.close();
      await jubilee.context.close();
    }
  });

  test("ISSUE-001 Store to Kitchen: the draft moves nothing, posting moves it once between departments", async ({ browser }) => {
    const ctx = await browser.newContext({ storageState: statePath("manager"), viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    try {
      const outlet = await outletByCode(page.request, CENTRAL);
      const rice = await materialByName(page.request, "Basmati Rice");
      const depts = await apiData<Array<{ id: string; name: string }>>(page.request, `/api/master/departments?outletId=${outlet.id}`);
      const storeDept = depts.find((d) => d.name === "Store")!;
      const kitchenDept = depts.find((d) => d.name === "Kitchen")!;
      expect(storeDept && kitchenDept).toBeTruthy();
      const before = await stockQty(page.request, outlet.id, rice.id);

      // More than the Store holds: the draft is accepted, posting is refused, nothing moves.
      await page.goto("/inventory/issues");
      await page.getByRole("button", { name: "New issue" }).click();
      let dlg = page.getByRole("dialog", { name: "New stock issue" });
      await dlg.getByLabel(/^From department/).selectOption(storeDept.id);
      await dlg.getByLabel(/^To department/).selectOption(kitchenDept.id);
      await dlg.getByLabel("Line 1 material").selectOption(rice.id);
      await dlg.getByLabel("Line 1 Qty").fill("100000");
      await dlg.getByRole("button", { name: "Create issue (draft)" }).click();
      await expect(page).toHaveURL(/\/inventory\/issues\/[^/]+$/);
      const tooMuchId = idFromUrl(page);
      await page.getByRole("button", { name: "Post issue", exact: true }).click();
      await page.getByRole("dialog", { name: "Post this issue?" }).getByRole("button", { name: "Confirm" }).click();
      await expect(page.getByRole("dialog", { name: "Post this issue?" }).getByText(/Insufficient stock of Basmati Rice in Store/)).toBeVisible();
      await page.getByRole("dialog", { name: "Post this issue?" }).getByRole("button", { name: "Cancel" }).click();
      expect(await movementsOf(page.request, outlet.id, rice.id, tooMuchId)).toHaveLength(0);

      // A normal issue.
      await page.goto("/inventory/issues");
      await page.getByRole("button", { name: "New issue" }).click();
      dlg = page.getByRole("dialog", { name: "New stock issue" });
      await dlg.getByLabel(/^From department/).selectOption(storeDept.id);
      await dlg.getByLabel(/^To department/).selectOption(kitchenDept.id);
      await dlg.getByLabel("Notes").fill(`E2E issue ${RUN}`);
      await dlg.getByLabel("Line 1 material").selectOption(rice.id);
      await dlg.getByLabel("Line 1 Qty").fill("1.5");
      await dlg.getByRole("button", { name: "Create issue (draft)" }).click();
      await expect(page).toHaveURL(/\/inventory\/issues\/[^/]+$/);
      const issueId = idFromUrl(page);
      expect(await movementsOf(page.request, outlet.id, rice.id, issueId)).toHaveLength(0);

      await transition(page, "Post issue", "Issued", "Post this issue?");
      const rows = await movementsOf(page.request, outlet.id, rice.id, issueId);
      expect(rows.map((r) => r.txnType).sort()).toEqual(["ISSUE", "ISSUE"]);
      const outRow = rows.find((r) => Number(r.qty) < 0)!;
      const inRow = rows.find((r) => Number(r.qty) > 0)!;
      expect(Number(outRow.qty)).toBeCloseTo(-1.5, 5);
      expect(Number(inRow.qty)).toBeCloseTo(1.5, 5);
      if (outRow.departmentId !== undefined) {
        expect(outRow.departmentId).toBe(storeDept.id);
        expect(inRow.departmentId).toBe(kitchenDept.id);
      }
      if (outRow.rate !== undefined) expect(Number(inRow.rate)).toBeCloseTo(Number(outRow.rate), 4);
      // The outlet's total stock does not change: the rice only moved between departments.
      expect(await stockQty(page.request, outlet.id, rice.id)).toBeCloseTo(before, 5);

      // Posting again is harmless.
      await apiCall(page.request, "POST", `/api/inventory/issues/${issueId}/post`, {});
      expect(await movementsOf(page.request, outlet.id, rice.id, issueId)).toHaveLength(2);

      await page.reload();
      await expect(statusBadge(page, "Issued")).toBeVisible();
      await expect(page.getByRole("table", { name: "Issue lines" }).getByRole("row").filter({ hasText: "Basmati Rice" })).toContainText("1.5");
    } finally {
      await ctx.close();
    }
  });
});
