import { test, expect } from "@playwright/test";
import { statePath, outletByCode, tableByCode, apiData, apiCall, apiAs, CENTRAL } from "./helpers";

/**
 * Reservations at the counter (RESTORA Desktop host stand, run by the cashier), on the disposable e2e database:
 *  - RES-002 book a name-only guest for 60 minutes on a table, find it on the day timeline, check it in, change its stay
 *    in Edit, seat it and complete it; the history lists every step.
 *  - RES-003 a guest past the grace period is flagged on the screen (banner + badge) and stays BOOKED until the cashier
 *    decides; cancelling asks for a reason and keeps it.
 *  - RES-004 a walk-in sits down at a free table; the same table cannot take a second walk-in.
 * The F-floor tables are used only here.
 */
test.use({ storageState: statePath("cashier") });

const pad = (n: number) => String(n).padStart(2, "0");
const localInput = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
const RUN = Date.now().toString(36).slice(-5);
type Row = { id: string; status: string; guestName: string | null; durationMins: number; tableId: string | null; late: boolean; cancelReason: string | null };

test.describe("reservations at the counter", () => {
  test("RES-002 book a name-only guest, see it on the timeline, check in, change the stay, seat and complete", async ({ page }) => {
    const outlet = await outletByCode(page.request, CENTRAL);
    const table = await tableByCode(page.request, outlet.id, "F1");
    const guest = `Asha ${RUN}`;
    const when = new Date(Date.now() + 10 * 60_000);
    const find = async () => (await apiData<{ items: Row[] }>(page.request, `/api/reservations?outletId=${outlet.id}&active=1&from=${encodeURIComponent(new Date(Date.now() - 3600_000).toISOString())}`)).items.find((r) => r.guestName === guest);

    await page.goto("/reservations");
    await page.getByRole("button", { name: "New reservation" }).click();
    const dlg = page.getByRole("dialog", { name: "New reservation" });
    await dlg.getByLabel(/^Guest name/).fill(guest);
    await dlg.getByLabel(/^Party size/).fill("3");
    await dlg.getByLabel(/^Date & time/).fill(localInput(when));
    await dlg.getByLabel(/^Hold the table for/).selectOption("60");
    await dlg.getByLabel(/^Table/).selectOption(table.id);
    await dlg.getByLabel(/^Special requests/).fill("Window seat");
    await dlg.getByRole("button", { name: "Book" }).click();
    await expect(dlg).toBeHidden();
    await expect.poll(async () => (await find())?.durationMins).toBe(60);

    await page.getByRole("button", { name: "Timeline" }).click();
    await expect(page.getByTestId("reservation-timeline").getByRole("button", { name: new RegExp(guest) })).toBeVisible();
    await page.getByRole("button", { name: "List" }).click();

    const row = page.getByRole("table", { name: "Reservations" }).getByRole("row").filter({ hasText: guest });
    await row.getByRole("button", { name: "Check in" }).click();
    await expect.poll(async () => (await find())?.status).toBe("ARRIVED");
    await expect(row.getByRole("button", { name: "No-show" })).toHaveCount(0);

    await row.getByRole("button", { name: "Edit" }).click();
    const edit = page.getByRole("dialog", { name: new RegExp(`Edit booking — ${guest}`) });
    await expect(edit.getByLabel(/^Date & time/)).toBeDisabled(); // arrived: the booked time is history
    await edit.getByLabel(/^Hold the table for/).selectOption("90");
    await edit.getByRole("button", { name: "Save changes" }).click();
    await expect(edit).toBeHidden();
    await expect.poll(async () => (await find())?.durationMins).toBe(90);

    await row.getByRole("button", { name: "Seat" }).click();
    const seat = page.getByRole("dialog", { name: "Seat party" });
    await seat.getByRole("button", { name: "Seat" }).click();
    await expect(seat).toBeHidden();
    await expect.poll(async () => (await find())?.status).toBe("SEATED");
    await row.getByRole("button", { name: "Complete" }).click();
    await expect.poll(async () => (await find())?.status).toBeUndefined(); // no longer active

    await page.getByRole("tab", { name: "History" }).click();
    const done = page.getByRole("table", { name: "Reservations" }).getByRole("row").filter({ hasText: guest });
    await done.getByRole("button", { name: `History of ${guest}` }).click();
    const history = page.getByRole("dialog", { name: `History — ${guest}` });
    for (const step of ["Booked", "Arrived", "Edited", "Seated", "Completed"]) await expect(history.getByText(step, { exact: true })).toBeVisible();
  });

  test("RES-003 a late guest is flagged, never cancelled by itself; cancelling keeps the reason", async ({ page }) => {
    const outlet = await outletByCode(page.request, CENTRAL);
    const guest = `Late ${RUN}`;
    const made = await apiCall<{ id: string }>(page.request, "POST", "/api/reservations", { outletId: outlet.id, partySize: 2, reservedAt: new Date(Date.now() - 25 * 60_000).toISOString(), guestName: guest });
    expect(made.status).toBe(200);
    await page.goto("/reservations");
    // The late-guest banner (the only alert that names late guests; Next.js also renders a route-announcer alert).
    await expect(page.getByRole("alert").filter({ hasText: /guests? (is|are) late/ })).toContainText(guest);
    await expect(page.getByTestId(`late-${made.body!.data.id}`)).toContainText(/Late \d+ min/);
    const one = async () => (await apiData<{ items: Row[] }>(page.request, `/api/reservations?outletId=${outlet.id}&from=${encodeURIComponent(new Date(Date.now() - 3600_000).toISOString())}`)).items.find((r) => r.id === made.body!.data.id)!;
    expect((await one()).status).toBe("BOOKED");

    const row = page.getByRole("table", { name: "Reservations" }).getByRole("row").filter({ hasText: guest });
    await row.getByRole("button", { name: "Cancel" }).click();
    const confirm = page.getByRole("dialog", { name: "Cancel reservation?" });
    await confirm.getByLabel(/Reason/).fill("Guest called, not coming");
    await confirm.getByRole("button", { name: "Cancel reservation" }).click();
    await expect.poll(async () => (await one()).status).toBe("CANCELLED");
    expect((await one()).cancelReason).toBe("Guest called, not coming");
  });

  test("RES-004 a walk-in sits down at a free table; the table then refuses a second walk-in", async ({ page }) => {
    const outlet = await outletByCode(page.request, CENTRAL);
    const table = await tableByCode(page.request, outlet.id, "F2");
    await page.goto("/reservations");
    await page.getByRole("button", { name: "Walk-in" }).click();
    const dlg = page.getByRole("dialog", { name: "Seat a walk-in" });
    await dlg.getByLabel(/^Name/).fill(`Walker ${RUN}`);
    await dlg.getByLabel(/^Table/).selectOption(table.id);
    await dlg.getByRole("button", { name: "Seat now" }).click();
    await expect(dlg).toBeHidden();
    expect((await tableByCode(page.request, outlet.id, "F2")).status).toBe("OCCUPIED");
    const again = await apiCall(page.request, "POST", "/api/reservations/walk-in", { outletId: outlet.id, tableId: table.id, partySize: 2 });
    expect(again.status).toBe(422);
    // Leave the table as it was for later runs: complete the walk-in.
    const owner = await apiAs("owner");
    const seated = (await apiData<{ items: Row[] }>(owner, `/api/reservations?outletId=${outlet.id}&status=SEATED`)).items.find((r) => r.tableId === table.id)!;
    expect((await apiCall(owner, "POST", `/api/reservations/${seated.id}/complete`, {})).status).toBe(200);
    await owner.dispose();
  });
});
