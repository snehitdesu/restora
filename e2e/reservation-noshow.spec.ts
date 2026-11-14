import { test, expect } from "@playwright/test";
import { statePath, outletByCode, tableByCode, apiData, apiCall, CENTRAL } from "./helpers";

/**
 * V6 increment 11: the reservation no-show, which had only been tested at the service level ("Button and service only").
 *   RES-005 the cashier marks a booking as a no-show from the Reservations screen (with confirmation): the booking is
 *           NO_SHOW with its time stamped, it offers no further actions, and the table's time is free for a new booking.
 * Synthetic guest; table F3 is used only here.
 */
test.use({ storageState: statePath("cashier") });
const RUN = Date.now().toString(36).slice(-5);
type Row = { id: string; status: string; guestName: string | null; noShowAt?: string | null; tableId: string | null };

test("RES-005 a booking marked as a no-show on screen frees the table's time", async ({ page }) => {
  const outlet = await outletByCode(page.request, CENTRAL);
  const table = await tableByCode(page.request, outlet.id, "F3");
  const guest = `Noshow ${RUN}`;
  const when = new Date(Date.now() + 20 * 60_000).toISOString();
  const made = await apiCall<{ id: string }>(page.request, "POST", "/api/reservations", { outletId: outlet.id, tableId: table.id, partySize: 2, reservedAt: when, durationMins: 60, guestName: guest });
  expect(made.status, JSON.stringify(made.body?.error)).toBe(200);
  const id = made.body!.data.id;
  const find = async () => (await apiData<{ items: Row[] }>(page.request, `/api/reservations?outletId=${outlet.id}&from=${encodeURIComponent(new Date(Date.now() - 3600_000).toISOString())}`)).items.find((r) => r.id === id);

  await page.goto("/reservations");
  const row = page.getByRole("table", { name: "Reservations" }).getByRole("row").filter({ hasText: guest });
  await row.getByRole("button", { name: "No-show" }).click();
  const confirm = page.getByRole("dialog", { name: "Mark as no-show?" });
  await expect(confirm).toContainText("did not come");
  await confirm.getByRole("button", { name: "Confirm" }).click();
  await expect.poll(async () => (await find())?.status).toBe("NO_SHOW");
  expect((await find())?.noShowAt).toBeTruthy();
  await expect(row.getByRole("button", { name: /Check in|Seat|No-show|Edit/ })).toHaveCount(0);

  // The same table and time can be booked again.
  const again = await apiCall(page.request, "POST", "/api/reservations", { outletId: outlet.id, tableId: table.id, partySize: 2, reservedAt: when, durationMins: 60, guestName: `After ${RUN}` });
  expect(again.status, JSON.stringify(again.body?.error)).toBe(200);
});
