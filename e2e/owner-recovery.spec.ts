import { test, expect, type Browser, type Page } from "@playwright/test";
import { statePath, appAlert, apiCall, confirmPasswordIfPrompted, PASSWORD, ROLES } from "./helpers";

/**
 * V6 increment 6: Owner recovery with an offline recovery code, through the real UI (hosted build).
 *
 *   OWNREC-001 a second Owner (added by the demo Owner through the staff API, behind password confirmation) sets a
 *              password, generates recovery codes in Account security (password confirmation), then, signed out,
 *              recovers the account at /recover with one code: the new password works, the old one does not, every
 *              earlier session is signed out, and the same code is refused the second time.
 *   OWNREC-002 /recover answers the same for a wrong code, an unknown email and a non-owner, and never shows a code or
 *              a password back.
 *
 * Uses only an Owner created by this spec; the demo accounts' passwords are never changed. Synthetic data only.
 */
const RUN = Date.now().toString(36);
const FIRST = "Kesari#Bath2026";
const RECOVERED = "Rava!Idli7788";
const email = `e2e-owner2-${RUN}@example.test`;
let codes: string[] = [];

async function freshPage(browser: Browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, storageState: { cookies: [], origins: [] } });
  return { context, page: await context.newPage() };
}

async function signInAs(page: Page, address: string, password: string) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(address);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

async function recover(page: Page, address: string, code: string, password: string) {
  await page.goto("/recover");
  await expect(page.getByRole("heading", { name: "Recover owner account" })).toBeVisible();
  await page.getByLabel("Owner email").fill(address);
  await page.getByLabel("Recovery code").fill(code);
  await page.getByLabel("New password", { exact: true }).fill(password);
  await page.getByLabel("Repeat new password").fill(password);
  await page.getByRole("button", { name: "Recover account" }).click();
}

test.describe.serial("Owner recovery (increment 6)", () => {
  test("OWNREC-001 a second Owner generates codes, recovers with one, and the code works only once", async ({ browser }) => {
    // 1. The demo Owner adds a second organization-wide Owner (staff.manage, behind password confirmation).
    const owner = await browser.newContext({ storageState: statePath("owner"), viewport: { width: 1280, height: 900 } });
    const op = await owner.newPage();
    await op.goto("/dashboard");
    expect((await apiCall(op.request, "POST", "/api/auth/reauth", { password: PASSWORD, scope: "staff.manage" })).status).toBe(200);
    const created = await apiCall<{ setup: { token: string } }>(op.request, "POST", "/api/staff", { name: `Second Owner ${RUN}`, email, role: "OWNER" });
    expect(created.status, JSON.stringify(created.body?.error)).toBe(200);
    const token = created.body!.data.setup.token;
    await owner.close();

    // 2. The new Owner sets a password with the one-time link and signs in.
    const first = await freshPage(browser);
    await first.page.goto(`/set-password#token=${token}`);
    await first.page.getByLabel("New password", { exact: true }).fill(FIRST);
    await first.page.getByLabel("Repeat new password").fill(FIRST);
    await first.page.getByRole("button", { name: "Set password" }).click();
    await expect(first.page.getByRole("status").filter({ hasText: `Password set for ${email}` })).toBeVisible();
    await signInAs(first.page, email, FIRST);
    await expect(first.page).toHaveURL(/\/dashboard$/);

    // 3. Account security: generate the recovery codes (password confirmation for security.manage).
    await first.page.goto("/account/security");
    await first.page.getByRole("button", { name: "Generate recovery codes" }).click();
    const list = first.page.getByRole("list", { name: "Recovery codes" });
    await confirmPasswordIfPrompted(first.page, list, FIRST);
    await expect(list).toBeVisible();
    codes = (await list.getByRole("listitem").allInnerTexts()).map((c) => c.trim()).filter(Boolean);
    expect(codes.length).toBeGreaterThanOrEqual(8);
    for (const c of codes) expect(c).toMatch(/^[A-Z0-9]{4}(-[A-Z0-9]{4}){3}$/);
    // first.page stays signed in: recovery must sign it out.

    // 4. Signed out, on another browser: recover with one code.
    const r = await freshPage(browser);
    await recover(r.page, email, codes[0], RECOVERED);
    await expect(r.page.getByText(`Password changed for ${email}`)).toBeVisible();
    await expect(r.page.getByText(`${codes.length - 1} unused recovery codes left`)).toBeVisible();
    expect(await r.page.content()).not.toContain(RECOVERED);

    // 5. Every earlier session is gone.
    await first.page.goto("/dashboard");
    await expect(first.page).toHaveURL(/\/login/);
    await first.context.close();

    // 6. The new password signs in; the old one does not.
    await signInAs(r.page, email, FIRST);
    await expect(appAlert(r.page)).toBeVisible();
    await expect(r.page).toHaveURL(/\/login/);
    await signInAs(r.page, email, RECOVERED);
    await expect(r.page).toHaveURL(/\/dashboard$/);
    await r.context.close();

    // 7. The same code is refused the second time.
    const again = await freshPage(browser);
    await recover(again.page, email, codes[0], "Another#Pass9911");
    await expect(appAlert(again.page)).toBeVisible();
    await expect(again.page.getByText(/Password changed for/)).toHaveCount(0);
    await again.context.close();
  });

  test("OWNREC-002 a wrong code, an unknown email and a non-owner get the same refusal; nothing is echoed", async ({ browser }) => {
    const p = await freshPage(browser);
    const answers: string[] = [];
    for (const [address, code] of [
      [email, "AAAA-BBBB-CCCC-DDDD"],
      [`nobody-${RUN}@example.test`, codes[1] ?? "AAAA-BBBB-CCCC-DDDD"],
      [ROLES.cashier, codes[1] ?? "AAAA-BBBB-CCCC-DDDD"],
    ] as const) {
      await recover(p.page, address, code, "Unused#Pass4455");
      await expect(appAlert(p.page)).toBeVisible();
      answers.push((await appAlert(p.page).innerText()).trim());
      expect(await p.page.content()).not.toContain("Unused#Pass4455");
    }
    expect(new Set(answers).size).toBe(1);
    // A code that was tried against another address is still unused for its own Owner.
    await recover(p.page, email, codes[1], "Second#Recover66");
    await expect(p.page.getByText(`Password changed for ${email}`)).toBeVisible();
    await p.context.close();
  });
});
