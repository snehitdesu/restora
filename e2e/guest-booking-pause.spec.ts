/**
 * Guest table requests and the owner's pause switch in real browsers (must-do: e2e for booking and pause):
 *   GUEST   : scans the restaurant QR on a phone -> Request a table -> the request reaches the restaurant
 *   MANAGER : Dashboard -> Pause -> the guest's booking form and ordering close at once -> Resume reopens them
 * Every step is checked against the server.
 */
import { test, expect, type Browser } from "@playwright/test";
import { statePath, outletByCode, apiAs, apiCall, apiData, CENTRAL } from "./helpers";

test.use({ storageState: statePath("manager") });

async function guestPhone(browser: Browser) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  return { context, page: await context.newPage() };
}

test.describe("guest table requests and the pause switch", () => {
  test("GBP-001 a guest requests a table; Pause closes requests and ordering; Resume reopens them", async ({ page, browser }) => {
    const outlet = await outletByCode(page.request, CENTRAL);
    const manager = await apiAs("manager");
    const issued = await apiCall<{ qrToken: string }>(manager, "POST", `/api/master/outlets/${outlet.id}/common-qr`);
    expect(issued.status).toBe(200);
    const token = issued.body!.data.qrToken;
    const guestName = `E2E Guest ${Date.now().toString(36)}`;
    const phone = `9${String(Date.now()).slice(-9)}`;

    try {
      // ---- GUEST: asks for a table tomorrow.
      const guest = await guestPhone(browser);
      const g = guest.page;
      await g.goto(`/t/${token}/book`);
      const form = g.getByRole("form", { name: "Table request" });
      await form.getByLabel("Your name").fill(guestName);
      await form.getByRole("textbox", { name: "Mobile number" }).fill(phone);
      await form.getByLabel("How many people").fill("2");
      const tomorrow = new Date(Date.now() + 36 * 3600_000).toISOString().slice(0, 10);
      await form.getByLabel("Date").fill(tomorrow);
      await form.getByLabel("Time").selectOption({ index: 1 });
      await form.getByRole("checkbox").check();
      await form.getByRole("button", { name: "Send request" }).click();
      await expect(g.getByTestId("booking-done")).toContainText("Request sent");

      const list = await apiData<{ items: Array<{ guestName: string | null; source: string | null; status: string }> } | Array<{ guestName: string | null; source: string | null; status: string }>>(manager, `/api/reservations?outletId=${outlet.id}&take=100`);
      const rows = Array.isArray(list) ? list : list.items;
      expect(rows.find((r) => r.guestName === guestName)).toMatchObject({ source: "ONLINE" });

      // ---- MANAGER: pauses guest ordering from the dashboard.
      await page.goto("/dashboard");
      const sw = page.getByTestId("online-ordering-switch");
      await sw.getByRole("button", { name: "Pause" }).click();
      await expect(sw.getByText("Paused")).toBeVisible();

      // ---- GUEST: the booking form is closed, and so is ordering.
      await g.goto(`/t/${token}/book`);
      await expect(g.getByText(/Table requests are paused right now/)).toBeVisible();
      await expect(g.getByRole("form", { name: "Table request" })).toHaveCount(0);
      await g.goto(`/t/${token}`);
      await expect(g.getByText(/Online ordering is paused right now/).first()).toBeVisible();

      // ---- MANAGER: resumes; the guest can ask for a table again.
      await sw.getByRole("button", { name: "Resume" }).click();
      await expect(sw.getByText("On", { exact: true })).toBeVisible();
      await g.goto(`/t/${token}/book`);
      await expect(g.getByRole("form", { name: "Table request" })).toBeVisible();
      await guest.context.close();
    } finally {
      await apiCall(manager, "POST", `/api/master/outlets/${outlet.id}/online-pause`, { paused: false });
    }
  });
});
