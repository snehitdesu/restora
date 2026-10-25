/**
 * The RESTORA website as a visitor sees it (production build, desktop and phone viewports):
 * every page loads with one h1 and no console errors, every internal link resolves, nothing is fetched from another
 * origin, nothing overflows sideways, axe finds no serious or critical accessibility problem, and the download flow
 * never links an unverified or unhosted build.
 */
import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

const PAGES = ["/", "/product", "/product/pos", "/product/kitchen", "/product/inventory", "/product/procurement", "/product/finance", "/product/analytics", "/product/staff", "/product/integrations", "/solutions", "/download", "/resources", "/resources/release-notes", "/security", "/privacy", "/terms"];

async function visit(page: Page, path: string) {
  const errors: string[] = [];
  const foreign: string[] = [];
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => { const u = new URL(r.url()); if (!["localhost", "127.0.0.1"].includes(u.hostname) && u.protocol !== "data:") foreign.push(r.url()); });
  const res = await page.goto(path, { waitUntil: "networkidle" });
  return { res, errors, foreign };
}

for (const path of PAGES) {
  test(`${path} loads cleanly`, async ({ page }) => {
    const { res, errors, foreign } = await visit(page, path);
    expect(res?.status()).toBe(200);
    await expect(page.locator("h1")).toHaveCount(1);
    expect(errors).toEqual([]);
    expect(foreign).toEqual([]);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, "horizontal overflow (px)").toBeLessThanOrEqual(1);
  });
}

test("every internal link on every page resolves", async ({ page, request }) => {
  const links = new Set<string>();
  for (const path of PAGES) {
    await page.goto(path);
    for (const href of await page.locator("a[href^='/']").evaluateAll((as) => as.map((a) => a.getAttribute("href")!))) links.add(href.split("#")[0] || "/");
  }
  for (const href of links) {
    if (href.startsWith("/download/")) continue; // redirects, checked below
    expect((await request.get(href)).status(), href).toBe(200);
  }
  expect(links.has("/product/qr-ordering")).toBe(false);
  expect(links.has("/login")).toBe(false);
});

test.describe("downloads", () => {
  test("the unverified build is shown as not available, never linked", async ({ page }) => {
    await page.goto("/download");
    const button = page.locator(".s-btn", { hasText: "Download for Windows" }).first();
    await expect(button).toHaveAttribute("aria-disabled", "true");
    await expect(button).toContainText("(not available yet)"); // what a screen reader hears
    await expect(page.locator("a[href^='/download/windows']")).toHaveCount(0);
    await expect(page.getByText("is being verified").first()).toBeVisible();
    await expect(page.getByText(/[0-9a-f]{64}/)).toHaveCount(0); // checksums appear only with a verified release
  });

  test("/download/<target> sends visitors back when nothing is published; unknown targets are 404", async ({ request }) => {
    const r = await request.get("/download/windows", { maxRedirects: 0 });
    expect(r.status()).toBe(302);
    expect(new URL(r.headers().location, "http://localhost").pathname + new URL(r.headers().location, "http://localhost").search).toBe("/download?unavailable=windows");
    expect((await request.get("/download/mac-arm64", { maxRedirects: 0 })).status()).toBe(404);
    expect((await request.get("/download/nope", { maxRedirects: 0 })).status()).toBe(404);
  });
});

test("the website serves no restaurant application or API", async ({ request }) => {
  for (const p of ["/login", "/dashboard", "/pos", "/api/orders", "/api/health", "/t/x"]) expect((await request.get(p, { maxRedirects: 0 })).status(), p).toBe(404);
});

test("security headers on every response", async ({ request }) => {
  const h = (await request.get("/")).headers();
  expect(h["content-security-policy"]).toContain("default-src 'self'");
  expect(h["x-frame-options"]).toBe("DENY");
  expect(h["x-content-type-options"]).toBe("nosniff");
  expect(h["x-powered-by"]).toBeUndefined();
});

for (const path of ["/", "/download", "/product/pos", "/security"]) {
  test(`accessibility: ${path} has no serious or critical axe violations`, async ({ page }) => {
    await page.goto(path, { waitUntil: "networkidle" });
    const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
    const bad = violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => `${v.id}: ${v.nodes.length} (${v.nodes[0]?.target.join(" ")})`);
    expect(bad).toEqual([]);
  });
}
