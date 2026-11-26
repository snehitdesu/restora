/**
 * One restaurant on many devices, through real browsers (each browser context is its own device: its own cookie
 * jar, viewport and user agent) against the production build and one shared database:
 *
 *   DEV-001 the same Owner is signed in on a PC and a phone at once; both are the same account in the same
 *           organization and see the same outlets;
 *   DEV-002 a new staff member is added on the Owner's PC, gets a one-time setup link that opens on THEIR phone
 *           (built on the app's public address), chooses a password there and signs in on two devices;
 *   DEV-003 an order the cashier sends on one device is on the kitchen's screen, a kitchen status change is seen
 *           by the cashier's other device, and the paid order is in the Owner's finance view on PC and phone alike;
 *   DEV-004 signing out on one device leaves the Owner's other device signed in;
 *   DEV-005 deactivating the staff member ends both of their devices at once;
 *   DEV-006 the Team screen says, before anyone clicks, whether an invitation e-mail can be sent (exactly what the
 *           server reports), never claims one was sent, and always hands over the link.
 *
 * Sessions of the shared role fixtures (e2e/.auth) are never signed out or revoked here.
 */
import { test, expect, devices, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { ROLES, PASSWORD, CENTRAL, statePath, apiAs, apiCall, apiData, outletByCode, confirmPasswordIfPrompted, appAlert } from "./helpers";

const RUN = Date.now().toString(36);
const STAFF = { name: "Devi Multi-Device", email: `e2e-devices-${RUN}@example.test`, password: "Masala#Dosa2026" };
const BASE = `http://localhost:${Number(process.env.E2E_PORT ?? 3210)}`;

type Me = { user: { id: string; email: string; organizationId: string }; access: { roles: string[] } };
type Device = { context: BrowserContext; page: Page };

async function newDevice(browser: Browser, kind: "pc" | "phone" | "tablet"): Promise<Device> {
  const profile = kind === "pc" ? { viewport: { width: 1440, height: 900 } } : kind === "phone" ? { ...devices["Pixel 7"] } : { viewport: { width: 1024, height: 768 }, hasTouch: true };
  // Explicitly signed out: a new context otherwise inherits the project's storage state.
  const context = await browser.newContext({ ...profile, storageState: { cookies: [], origins: [] } });
  return { context, page: await context.newPage() };
}
async function signInOn(d: Device, email: string, password: string) {
  await d.page.goto("/login");
  await d.page.getByLabel("Email").fill(email);
  await d.page.getByRole("button", { name: "Continue" }).click();
  await d.page.getByLabel("Password").fill(password);
  await d.page.getByRole("button", { name: "Sign in" }).click();
  await expect(d.page).not.toHaveURL(/\/login/);
}
const me = (d: Device) => apiCall<Me>(d.page.request, "GET", "/api/auth/me");
const sessionCookie = async (d: Device) => (await d.context.cookies()).find((c) => c.name === "aharos_session")?.value;

test.describe.serial("one restaurant on many devices", () => {
  let ownerPc: Device, ownerPhone: Device, staffPhone: Device, staffTablet: Device;
  let setupLink = "";

  test.afterAll(async () => {
    for (const d of [ownerPc, ownerPhone, staffPhone, staffTablet]) await d?.context.close();
  });

  test("DEV-001 the same Owner on a PC and a phone at once: one account, one organization, the same outlets", async ({ browser }) => {
    ownerPc = await newDevice(browser, "pc");
    ownerPhone = await newDevice(browser, "phone");
    await signInOn(ownerPc, ROLES.owner, PASSWORD);
    await signInOn(ownerPhone, ROLES.owner, PASSWORD);

    const [a, b] = [await me(ownerPc), await me(ownerPhone)];
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(b.body!.data.user).toEqual(a.body!.data.user);
    expect(a.body!.data.access.roles).toContain("OWNER");
    // Two independent sessions: signing in on the phone did not replace or end the PC's.
    expect(await sessionCookie(ownerPc)).not.toBe(await sessionCookie(ownerPhone));
    expect((await me(ownerPc)).status).toBe(200);

    const outletsPc = await apiData<Array<{ id: string }>>(ownerPc.page.request, "/api/master/outlets");
    const outletsPhone = await apiData<Array<{ id: string }>>(ownerPhone.page.request, "/api/master/outlets");
    expect(outletsPhone.map((o) => o.id).sort()).toEqual(outletsPc.map((o) => o.id).sort());
    expect(outletsPc.length).toBeGreaterThan(0);
  });

  test("DEV-002 staff added on the Owner's PC sets a password on their own phone and signs in on two devices", async ({ browser }) => {
    const page = ownerPc.page;
    await page.goto("/staff");
    await page.getByRole("button", { name: "Add staff" }).click();
    const dialog = page.getByRole("dialog", { name: "Add staff member" });
    await dialog.getByLabel("Name").fill(STAFF.name);
    await dialog.getByLabel("Email").fill(STAFF.email);
    await dialog.getByRole("combobox").first().selectOption("CASHIER");
    // DEV-006: the screen says, before anyone clicks, exactly what the server can do. (Whether a messaging provider is
    // connected in this database depends on which specs ran before; the screen must be truthful either way.)
    const options = await apiData<{ linkBase: string | null; email: { available: boolean; reason?: string } }>(page.request, "/api/staff/invite-options");
    expect(options.linkBase).toBe(BASE);
    const emailBox = dialog.getByRole("checkbox", { name: /E-mail them the invitation/ });
    if (options.email.available) {
      await expect(emailBox).toBeEnabled();
      await expect(dialog.getByTestId("invite-email-unavailable")).toHaveCount(0);
    } else {
      await expect(emailBox).toBeDisabled();
      await expect(dialog.getByTestId("invite-email-unavailable")).toContainText(options.email.reason!.replace(/\.$/, ""));
    }
    await expect(emailBox).not.toBeChecked();
    await dialog.getByRole("button", { name: "Add", exact: true }).click();
    const linkDialog = page.getByRole("dialog", { name: "Password setup link" });
    await confirmPasswordIfPrompted(page, linkDialog);
    setupLink = await linkDialog.getByTestId("password-link").inputValue();
    // Built on the app's public address (PUBLIC_BASE_URL of this deployment), with the secret only in the fragment.
    expect(setupLink.startsWith(`${BASE}/set-password#token=`)).toBe(true);
    expect(new URL(setupLink).search).toBe("");
    await expect(linkDialog.getByTestId("invite-status")).toHaveCount(0); // no e-mail was asked for, and nothing claims one was sent
    // This test deployment's public address is a loopback address, and the dialog says what that means
    // (a real deployment's https address gets the "own phone or computer" text: tests/ui/staff-ops-screens.test.tsx).
    await expect(linkDialog.getByTestId("password-link-local")).toBeVisible();
    await linkDialog.getByRole("button", { name: "Done" }).click();
    const inviteButton = page.getByRole("button", { name: `E-mail an invitation to ${STAFF.name}` });
    if (options.email.available) {
      await expect(page.getByTestId("invite-email-status")).toHaveCount(0);
      await expect(inviteButton).toBeEnabled();
    } else {
      await expect(page.getByTestId("invite-email-status")).toContainText("Invitation e-mail is not available");
      await expect(inviteButton).toBeDisabled();
    }

    // The employee's own phone: never signed in to anything, opens the link, chooses a password.
    staffPhone = await newDevice(browser, "phone");
    await staffPhone.page.goto(setupLink);
    await expect(staffPhone.page.getByRole("heading", { name: "Set your password" })).toBeVisible();
    await expect(staffPhone.page).toHaveURL(/\/set-password$/);
    await staffPhone.page.getByLabel("New password", { exact: true }).fill(STAFF.password);
    await staffPhone.page.getByLabel("Repeat new password").fill(STAFF.password);
    await staffPhone.page.getByRole("button", { name: "Set password" }).click();
    await expect(staffPhone.page.getByRole("status").filter({ hasText: `Password set for ${STAFF.email}` })).toBeVisible();

    await signInOn(staffPhone, STAFF.email, STAFF.password);
    staffTablet = await newDevice(browser, "tablet");
    await signInOn(staffTablet, STAFF.email, STAFF.password);
    const [p, t, o] = [await me(staffPhone), await me(staffTablet), await me(ownerPc)];
    expect(p.body!.data.user.email).toBe(STAFF.email);
    expect(t.body!.data.user.id).toBe(p.body!.data.user.id);
    // The server put them in the Owner's organization with the role that was granted, nothing more.
    expect(p.body!.data.user.organizationId).toBe(o.body!.data.user.organizationId);
    expect(p.body!.data.access.roles).toEqual(["CASHIER"]);
    expect((await apiCall(staffPhone.page.request, "GET", "/api/staff/roles")).status).toBe(403);

    // The link is spent: a third device cannot use it.
    const other = await newDevice(browser, "pc");
    await other.page.goto(setupLink);
    await other.page.getByLabel("New password", { exact: true }).fill("Filter!Coffee88");
    await other.page.getByLabel("Repeat new password").fill("Filter!Coffee88");
    await other.page.getByRole("button", { name: "Set password" }).click();
    await expect(appAlert(other.page)).toContainText("invalid or has expired");
    await other.context.close();
  });

  test("DEV-003 an order sent on one device reaches the kitchen, the other devices and the Owner's finance view", async () => {
    const outlet = await outletByCode(ownerPc.page.request, CENTRAL);
    const created = await apiCall<{ id: string }>(staffPhone.page.request, "POST", "/api/orders", { outletId: outlet.id, channel: "TAKEAWAY" });
    expect(created.body?.ok, JSON.stringify(created.body?.error)).toBe(true);
    const orderId = created.body!.data.id;
    expect((await apiCall(staffPhone.page.request, "POST", `/api/orders/${orderId}/items`, { name: `Device Dosa ${RUN}`, qty: 1, unitPrice: 150 })).body?.ok).toBe(true);
    expect((await apiCall(staffPhone.page.request, "POST", `/api/orders/${orderId}/submit`, {})).body?.ok).toBe(true);

    // The kitchen's own device (the shared kitchen session) lists the ticket and moves it on.
    const kitchen = await apiAs("kitchen");
    const tickets = await apiData<Array<{ id: string; orderId: string; status: string }>>(kitchen, `/api/kitchen/kots?outletId=${outlet.id}`);
    const ticket = tickets.find((k) => k.orderId === orderId);
    expect(ticket, "the kitchen sees the cashier's ticket").toBeTruthy();
    const moved = await apiCall(kitchen, "POST", `/api/kitchen/kots/${ticket!.id}/status`, { status: "ACCEPTED" });
    expect(moved.body?.ok, JSON.stringify(moved.body?.error)).toBe(true);
    await kitchen.dispose();

    // The cashier's other device and the Owner's phone read the same order in its new state.
    for (const d of [staffTablet, ownerPhone]) {
      const o = await apiData<{ id: string; items: Array<{ name: string }>; kots?: Array<{ id: string; status: string }> }>(d.page.request, `/api/orders/${orderId}`);
      expect(o.items.map((i) => i.name)).toEqual([`Device Dosa ${RUN}`]);
      expect(o.kots?.find((k) => k.id === ticket!.id)?.status).toBe("ACCEPTED");
    }

    // Paid on the tablet; the payment is in the Owner's finance list on the PC and on the phone.
    const order = await apiData<{ total: string }>(staffTablet.page.request, `/api/orders/${orderId}`);
    const pay = await apiCall<{ id: string }>(staffTablet.page.request, "POST", "/api/payments", { orderId, method: "CASH", amount: Number(order.total) });
    expect(pay.body?.ok, JSON.stringify(pay.body?.error)).toBe(true);
    const verified = await apiCall<{ orderSettled: boolean }>(staffTablet.page.request, "POST", `/api/payments/${pay.body!.data.id}/verify`, {});
    expect(verified.body?.data.orderSettled).toBe(true);
    for (const d of [ownerPc, ownerPhone]) {
      const r = await apiCall(d.page.request, "GET", `/api/finance/payments?outletId=${outlet.id}&take=100`);
      expect(r.status).toBe(200);
      expect(JSON.stringify(r.body!.data)).toContain(pay.body!.data.id);
    }
    // The same role limits apply on every device: a cashier has no staff administration, no audit log and (V6 B-11) no
    // finance reads, on the phone or the tablet.
    for (const d of [staffPhone, staffTablet]) {
      expect((await apiCall(d.page.request, "GET", `/api/finance/payments?outletId=${outlet.id}&take=5`)).status).toBe(403);
      expect((await apiCall(d.page.request, "GET", "/api/staff/invite-options")).status).toBe(403);
      expect((await apiCall(d.page.request, "GET", "/api/audit?take=5")).status).toBe(403);
    }
  });

  test("DEV-004 signing out on the phone leaves the Owner's PC signed in", async () => {
    const phoneCookie = await sessionCookie(ownerPhone);
    expect((await apiCall(ownerPhone.page.request, "POST", "/api/auth/logout", {})).status).toBe(200);
    await ownerPhone.page.goto("/dashboard");
    await expect(ownerPhone.page).toHaveURL(/\/login/);
    expect((await me(ownerPc)).status).toBe(200);
    await ownerPc.page.goto("/dashboard");
    await expect(ownerPc.page).toHaveURL(/\/dashboard$/);
    // The phone's old cookie is dead on the server, not just forgotten by the phone.
    await ownerPhone.context.addCookies([{ name: "aharos_session", value: phoneCookie!, url: BASE }]);
    expect((await me(ownerPhone)).status).toBe(401);
  });

  test("DEV-005 deactivating the staff member ends both of their devices at once", async () => {
    expect((await me(staffPhone)).status).toBe(200);
    expect((await me(staffTablet)).status).toBe(200);
    const page = ownerPc.page;
    await page.goto("/staff");
    const row = page.getByRole("row").filter({ hasText: STAFF.email });
    await row.getByRole("button", { name: "Deactivate", exact: true }).click();
    await page.getByRole("dialog", { name: `Deactivate ${STAFF.name}?` }).getByRole("button", { name: "Deactivate" }).click();
    await confirmPasswordIfPrompted(page, row.getByRole("button", { name: "Activate", exact: true }));

    for (const d of [staffPhone, staffTablet]) {
      expect((await me(d)).status).toBe(401);
      await d.page.goto("/pos");
      await expect(d.page).toHaveURL(/\/login/);
    }
    await staffPhone.page.getByLabel("Email").fill(STAFF.email);
    await staffPhone.page.getByRole("button", { name: "Continue" }).click();
    await staffPhone.page.getByLabel("Password").fill(STAFF.password);
    await staffPhone.page.getByRole("button", { name: "Sign in" }).click();
    await expect(appAlert(staffPhone.page)).toBeVisible();
    await expect(staffPhone.page).toHaveURL(/\/login/);
    // The Owner's own session is untouched.
    expect((await me(ownerPc)).status).toBe(200);
  });
});
