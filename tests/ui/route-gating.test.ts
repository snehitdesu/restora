/**
 * Every back-office page under src/app/(app) is gated by the nav rule that
 * owns its path (see lib/auth/gate.tsx). This walks the real page files and
 * checks that (1) each one calls `gated(<its own path>)`, and (2) that path
 * resolves to a built (non-planned) nav entry — so no screen silently ends up
 * with "no permission required", and nav never links to a missing page.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { NAV_ITEMS, navFor } from "@/lib/nav";

const root = path.join(process.cwd(), "src", "app", "(app)");

function pages(dir: string, segs: string[] = []): Array<{ route: string; file: string }> {
  const out: Array<{ route: string; file: string }> = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) out.push(...pages(path.join(dir, e.name), [...segs, e.name]));
    else if (e.name === "page.tsx") out.push({ route: "/" + segs.join("/"), file: path.join(dir, e.name) });
  }
  return out;
}

const all = pages(root);
const example = (route: string) => route.replace(/\[(\w+)\]/g, "x123");

describe("route gating", () => {
  it("finds the back-office pages", () => {
    expect(all.length).toBeGreaterThan(40);
  });

  // A section landing page (UI phase 1) lists only the pages the user may already open; its figures (phase 5) come from
  // endpoints that check their own permissions (next test).
  const SECTION_PAGE = "/hub/[slug]";

  it.each(all.filter((p) => p.route !== "/dashboard" && p.route !== SECTION_PAGE))("$route is gated on its own path by a built nav rule", ({ route, file }) => {
    const src = fs.readFileSync(file, "utf8");
    const staticPart = route.replace(/\/\[\w+\]$/, "");
    expect(src.includes(`gated("${staticPart}`) || src.includes("gated(`" + staticPart), `${file} must call gated() with its own path`).toBe(true);
    const owner = navFor(example(route));
    expect(owner, `no nav rule owns ${route}`).toBeDefined();
    expect(owner!.planned).toBeUndefined();
  });

  it("a section landing page is gated (signed in, an outlet), lists only the permission-filtered nav, and reads figures only from permission-checked endpoints", () => {
    expect(all.some((p) => p.route === SECTION_PAGE)).toBe(true);
    expect(fs.readFileSync(path.join(root, "hub", "[slug]", "page.tsx"), "utf8")).toContain("gated(`/hub/${slug}`");
    const hub = fs.readFileSync(path.join(process.cwd(), "src", "features", "hub", "SectionHub.tsx"), "utf8");
    expect(hub).toContain("useNavItems()");
    expect(hub).not.toMatch(/api\(|fetch\(/);
    const figures = fs.readFileSync(path.join(process.cwd(), "src", "features", "hub", "SectionFigures.tsx"), "utf8");
    expect([...figures.matchAll(/useQuery<.*?>\([^"]*"(\/api\/[^"]+)"/g)].map((m) => m[1]).sort()).toEqual(["/api/analytics/page-counts", "/api/analytics/section-summary", "/api/inventory/low-stock", "/api/inventory/stock"]);
    const summary = fs.readFileSync(path.join(process.cwd(), "src", "server", "services", "sectionSummary.ts"), "utf8");
    for (const p of ["purchase.view", "finance.view", "customer.view"]) expect(summary).toContain(`may("${p}")`);
  });

  it("every visible nav entry has a page", () => {
    // POS, KDS and the Phase 6 phone apps are full-screen surfaces outside the (app) shell group.
    const standalone = ["pos", "kitchen", "captain", "manager"].filter((d) => fs.existsSync(path.join(process.cwd(), "src", "app", d, "page.tsx"))).map((d) => `/${d}`);
    const routes = new Set([...all.map((p) => p.route), ...standalone]);
    for (const item of NAV_ITEMS.filter((n) => !n.planned)) expect(routes.has(item.href), item.href).toBe(true);
  });
});
