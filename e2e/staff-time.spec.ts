/**
 * Staff operations the 2026-11-13 audit found built but never driven on screen:
 *
 *   ATT-001  the Cashier checks in and out from their own screen (a second check-in while on shift is refused); the
 *            Manager sees it under "This outlet" and corrects it with a reason; the correction persists; the Cashier
 *            cannot correct attendance.
 *   LEAVE-001 the Cashier requests leave; the Manager approves one request and rejects another; each shows who decided;
 *            the Cashier cannot approve; an end date before the start date is refused.
 *   TASK-001 a task for the Cashier is refused (the Cashier's role cannot see Tasks, so it could never be done); the
 *            Manager assigns one to the Kitchen; the cook starts and finishes it but cannot verify it; the Manager
 *            verifies it; the Kitchen cannot create tasks.
 *
 * Synthetic seed data only. Effects are read back through the real API.
 */
import { test, expect, type Browser } from "@playwright/test";
import { statePath, outletByCode, apiData, apiCall, CENTRAL } from "./helpers";

const RUN = Date.now().toString(36);
type Attendance = { id: string; userId: string; checkIn: string; checkOut: string | null; status: string; note: string | null };
type Leave = { id: string; userId: string; status: string; reason: string | null; approvedByName: string | null };
type Task = { id: string; title: string; status: string; assignedToId: string | null };

const as = async (browser: Browser, role: "cashier" | "manager" | "kitchen") => {
  const context = await browser.newContext({ storageState: statePath(role), viewport: { width: 1440, height: 900 } });
  return { context, page: await context.newPage() };
};
const me = async (req: import("@playwright/test").APIRequestContext) => (await apiData<{ user: { id: string; name: string } }>(req, "/api/auth/me")).user;

test.describe.serial("staff time", () => {
  test("ATT-001 check in and out; the Manager corrects with a reason; the Cashier cannot", async ({ browser }) => {
    const c = await as(browser, "cashier");
    const m = await as(browser, "manager");
    try {
      const cashier = await me(c.page.request);
      const outlet = await outletByCode(c.page.request, CENTRAL);
      await c.page.goto("/staff/attendance");
      if (await c.page.getByRole("button", { name: "Check out" }).isVisible()) await c.page.getByRole("button", { name: "Check out" }).click();
      await c.page.getByRole("button", { name: "Check in here" }).click();
      await expect(c.page.getByText(/Checked in at .* · on shift for/)).toBeVisible();
      // Already on shift: a second check-in is refused by the server.
      expect((await apiCall(c.page.request, "POST", "/api/staff/attendance/check-in", { outletId: outlet.id })).status).toBeGreaterThanOrEqual(400);
      await c.page.getByRole("button", { name: "Check out" }).click();
      await expect(c.page.getByText("You are not checked in.")).toBeVisible();

      const rows = (await apiData<{ items: Attendance[] }>(c.page.request, `/api/staff/attendance?userId=${cashier.id}&take=5`)).items;
      const row = rows[0];
      expect(row.checkOut).toBeTruthy();
      // The cashier cannot correct attendance.
      const patch = await c.page.request.patch(`/api/staff/attendance/${row.id}`, { data: { status: "LATE", note: "self-correction" }, headers: { origin: new URL(c.page.url()).origin } });
      expect(patch.status()).toBe(403);

      await m.page.goto("/staff/attendance");
      await m.page.getByRole("tab", { name: "This outlet" }).click();
      const line = m.page.getByRole("table", { name: "Attendance" }).getByRole("row").filter({ hasText: cashier.name }).first();
      await line.getByRole("button", { name: "Correct" }).click();
      const dlg = m.page.getByRole("dialog", { name: `Correct attendance — ${cashier.name}` });
      await dlg.getByLabel("Status").selectOption("LATE");
      await dlg.getByLabel(/^Reason/).fill(`Bus strike ${RUN}`);
      await dlg.getByRole("button", { name: "Save correction" }).click();
      await expect(dlg).toBeHidden();
      await m.page.reload();
      await m.page.getByRole("tab", { name: "This outlet" }).click();
      await expect(m.page.getByRole("table", { name: "Attendance" }).getByRole("row").filter({ hasText: `Bus strike ${RUN}` })).toContainText("Late");
      const after = (await apiData<{ items: Attendance[] }>(m.page.request, `/api/staff/attendance?userId=${cashier.id}&take=5`)).items.find((a) => a.id === row.id)!;
      expect(after.status).toBe("LATE");
    } finally {
      await c.context.close();
      await m.context.close();
    }
  });

  test("LEAVE-001 request, approve, reject; who decided is shown; the Cashier cannot decide; dates are checked", async ({ browser }) => {
    const c = await as(browser, "cashier");
    const m = await as(browser, "manager");
    try {
      const outlet = await outletByCode(c.page.request, CENTRAL);
      const cashier = await me(c.page.request);
      const request = async (from: string, to: string, reason: string) => {
        await c.page.getByRole("button", { name: "Request leave" }).click();
        const dlg = c.page.getByRole("dialog", { name: "Request leave" });
        await dlg.getByLabel(/^From/).fill(from);
        await dlg.getByLabel(/^To/).fill(to);
        await dlg.getByLabel("Reason").fill(reason);
        await dlg.getByRole("button", { name: "Submit request" }).click();
        await expect(dlg).toBeHidden();
      };
      await c.page.goto("/staff/leave");
      await request("2027-02-01", "2027-02-03", `Wedding ${RUN}`);
      await request("2027-03-10", "2027-03-10", `Errand ${RUN}`);
      await expect(c.page.getByRole("table", { name: "Leave requests" }).getByRole("row").filter({ hasText: `Wedding ${RUN}` })).toContainText("Pending");
      // The end before the start is refused by the server.
      expect((await apiCall(c.page.request, "POST", "/api/staff/leave", { outletId: outlet.id, fromDate: "2027-04-05", toDate: "2027-04-01" })).status).toBe(422);

      const mine = (await apiData<{ items: Leave[] }>(c.page.request, `/api/staff/leave?userId=${cashier.id}&take=50`)).items;
      const wedding = mine.find((l) => l.reason === `Wedding ${RUN}`)!;
      expect((await apiCall(c.page.request, "POST", `/api/staff/leave/${wedding.id}/approve`, {})).status).toBe(403);

      await m.page.goto("/staff/leave");
      const table = m.page.getByRole("table", { name: "Leave requests" });
      await table.getByRole("row").filter({ hasText: `Wedding ${RUN}` }).getByRole("button", { name: "Approve" }).click();
      await expect(table.getByRole("row").filter({ hasText: `Errand ${RUN}` })).toBeVisible();
      await table.getByRole("row").filter({ hasText: `Errand ${RUN}` }).getByRole("button", { name: "Reject" }).click();
      await m.page.getByRole("dialog", { name: "Reject leave request?" }).getByRole("button", { name: "Reject" }).click();

      await c.page.reload();
      const ct = c.page.getByRole("table", { name: "Leave requests" });
      await expect(ct.getByRole("row").filter({ hasText: `Wedding ${RUN}` })).toContainText("Approved");
      await expect(ct.getByRole("row").filter({ hasText: `Wedding ${RUN}` })).toContainText("Manoj Manager");
      await expect(ct.getByRole("row").filter({ hasText: `Errand ${RUN}` })).toContainText("Rejected");
      // A decided request cannot be decided again.
      expect((await apiCall(m.page.request, "POST", `/api/staff/leave/${wedding.id}/reject`, {})).status).toBeGreaterThanOrEqual(400);
    } finally {
      await c.context.close();
      await m.context.close();
    }
  });

  test("TASK-001 a task for the Cashier is refused (no task access); the Kitchen starts and finishes one, only the Manager verifies", async ({ browser }) => {
    const k = await as(browser, "kitchen");
    const c = await as(browser, "cashier");
    const m = await as(browser, "manager");
    try {
      const outlet = await outletByCode(m.page.request, CENTRAL);
      const cook = await me(k.page.request);
      const cashier = await me(c.page.request);
      const title = `Deep-clean the fryer ${RUN}`;
      const newTask = async (assignee: string) => {
        await m.page.getByRole("button", { name: "New task" }).click();
        const dlg = m.page.getByRole("dialog", { name: "New task" });
        await dlg.getByLabel(/^Title/).fill(title);
        await dlg.getByLabel("Details").fill("Before the dinner service");
        await dlg.getByLabel("Assign to").selectOption({ label: assignee });
        await dlg.getByLabel("Priority").selectOption("HIGH");
        await dlg.getByRole("button", { name: "Create task" }).click();
        return dlg;
      };
      await m.page.goto("/staff/tasks");
      // The Cashier's role has no access to Tasks: such a task could never be seen or finished, so it is refused.
      const refused = await newTask(cashier.name);
      // The refusal is shown against the "Assign to" field.
      await expect(refused.getByRole("alert").filter({ hasText: "This person's role cannot see tasks" })).toBeVisible();
      await refused.getByRole("button", { name: "Cancel" }).click();
      await expect(c.page.goto("/staff/tasks").then(() => c.page.getByRole("heading", { name: "Not available" }))).resolves.toBeVisible();
      expect((await apiData<{ items: Task[] }>(m.page.request, `/api/staff/tasks?outletId=${outlet.id}&take=100`)).items.filter((t) => t.title === title)).toHaveLength(0);

      await expect(await newTask(cook.name)).toBeHidden();
      // The Kitchen creates no tasks.
      expect((await apiCall(k.page.request, "POST", "/api/staff/tasks", { outletId: outlet.id, title: "Not allowed" })).status).toBe(403);

      await k.page.goto("/staff/tasks");
      const row = () => k.page.getByRole("table", { name: "Tasks" }).getByRole("row").filter({ hasText: title });
      await expect(row()).toContainText("You");
      await row().getByRole("button", { name: "Start" }).click();
      await expect(row()).toContainText("In progress");
      await row().getByRole("button", { name: "Done" }).click();
      await expect(row()).toContainText("Done");
      await expect(row().getByRole("button", { name: "Verify" })).toHaveCount(0);
      const task = (await apiData<{ items: Task[] }>(k.page.request, `/api/staff/tasks?outletId=${outlet.id}&take=100`)).items.find((t) => t.title === title)!;
      expect((await apiCall(k.page.request, "POST", `/api/staff/tasks/${task.id}/transition`, { to: "VERIFIED" })).status).toBe(403);

      await m.page.reload();
      const mrow = m.page.getByRole("table", { name: "Tasks" }).getByRole("row").filter({ hasText: title });
      await mrow.getByRole("button", { name: "Verify" }).click();
      await expect(mrow).toContainText("Verified");
      expect((await apiData<{ items: Task[] }>(m.page.request, `/api/staff/tasks?outletId=${outlet.id}&take=100`)).items.find((t) => t.id === task.id)!.status).toBe("VERIFIED");
    } finally {
      await k.context.close();
      await c.context.close();
      await m.context.close();
    }
  });
});
