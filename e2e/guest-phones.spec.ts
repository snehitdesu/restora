/**
 * Roadmap G-28: the guest QR pages as a small Android phone shows them. Runs in the "guest-phone" project
 * (playwright.config.ts): Chromium emulating a touch phone 360 × 640 at 3× density, the narrowest common size; SF-001 in
 * storefront.spec.ts walks the 390 / 393 / 430 widths.
 *
 *   GP-001 360 × 640: home → menu → item sheet → cart → checkout with no side-scrolling, the cart one tap away after a
 *          long scroll, and every main action at least 44 px tall (a thumb, not a mouse).
 *   GP-002 large text (the phone's font size at 150%): the landing, menu and cart still fit the width.
 *
 * Run: `npx playwright test --project=guest-phone` after `npm run build` (needs the e2e database, like every spec).
 */
import { test, expect, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { outletByCode, apiAs, apiData, CENTRAL } from "./helpers";

type TableRow = { id: string; code: string; qrToken: string | null };

async function tableToken(manager: APIRequestContext, code: string) {
  const outlet = await outletByCode(manager, CENTRAL);
  const t = (await apiData<TableRow[]>(manager, `/api/master/tables?outletId=${outlet.id}`)).find((x) => x.code === code);
  expect(t?.qrToken, `QR token for ${code}`).toBeTruthy();
  return t!.qrToken!;
}
const noSideScroll = async (p: Page, where: string) =>
  expect(await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `horizontal overflow on ${where}`).toBeLessThanOrEqual(0);
const thumbSized = async (l: Locator, what: string) => expect((await l.boundingBox())!.height, `${what}: touch target height`).toBeGreaterThanOrEqual(44);

test.describe("guest pages on a small phone", () => {
  test("GP-001 360 × 640: home → menu → item → cart → checkout fits, the cart stays in reach, main actions are thumb-sized", async ({ page }) => {
    expect(page.viewportSize()).toEqual({ width: 360, height: 640 });
    const token = await tableToken(await apiAs("manager"), "F2");
    await page.goto(`/t/${token}`);
    const orderNow = page.getByRole("button", { name: "Order now" });
    await expect(orderNow).toBeVisible();
    await thumbSized(orderNow, "Order now");
    await noSideScroll(page, "home");

    await orderNow.click();
    await expect(page.getByRole("navigation", { name: "Menu categories" })).toBeVisible();
    await noSideScroll(page, "menu");
    const add = page.getByRole("button", { name: "Add Chicken Biryani" });
    await thumbSized(add, "Add Chicken Biryani");
    await add.click();
    const sheet = page.getByRole("dialog", { name: "Chicken Biryani" });
    await expect(sheet).toBeVisible();
    await noSideScroll(page, "item sheet");
    await sheet.getByRole("radio", { name: /Medium/ }).check();
    const addToCart = sheet.getByRole("button", { name: /^Add to cart/ });
    await thumbSized(addToCart, "Add to cart");
    await addToCart.click();
    await expect(sheet).toBeHidden();

    await page.mouse.wheel(0, 4000);
    const bar = page.getByRole("link", { name: /^View cart: 1 item/ });
    await expect(bar).toBeInViewport();
    await thumbSized(bar, "View cart");
    await bar.click();
    await expect(page.getByRole("heading", { name: "Your order" })).toBeVisible();
    await noSideScroll(page, "cart");
    const proceed = page.getByRole("link", { name: /^Proceed to checkout/ });
    await thumbSized(proceed, "Proceed to checkout");
    await proceed.click();
    await expect(page.getByRole("heading", { name: "Checkout" })).toBeVisible();
    await noSideScroll(page, "checkout");
  });

  test("GP-002 large text (150%): the landing, menu and cart still fit the width", async ({ page }) => {
    // What a phone's "large font" setting does to a web page: every rem grows.
    await page.addInitScript(() => {
      document.addEventListener("DOMContentLoaded", () => { document.documentElement.style.fontSize = "150%"; });
    });
    const token = await tableToken(await apiAs("manager"), "F2");
    await page.goto(`/t/${token}`);
    await expect(page.getByRole("button", { name: "Order now" })).toBeVisible();
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).fontSize)).toBe("24px");
    await noSideScroll(page, "home, large text");
    await page.getByRole("button", { name: "Order now" }).click();
    await expect(page.getByRole("navigation", { name: "Menu categories" })).toBeVisible();
    await noSideScroll(page, "menu, large text");
    await page.getByRole("button", { name: "Add Masala Chai" }).click();
    await page.getByRole("link", { name: /^View cart/ }).click();
    await expect(page.getByRole("heading", { name: "Your order" })).toBeVisible();
    await noSideScroll(page, "cart, large text");
  });
});
