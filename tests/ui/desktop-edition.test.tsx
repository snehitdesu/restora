// @vitest-environment jsdom
/**
 * RESTORA Desktop edition (lib/edition.ts), client side: deferred features leave the menu and the core screens
 * that touch them, the desktop never calls their APIs, and the hosted edition is unchanged. The page gates
 * (gate.tsx requireFeature / gated) are checked against the real page files.
 */
import "@testing-library/jest-dom/vitest";
import fs from "node:fs";
import path from "node:path";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { state, installFetch, teardown, renderAs, OUT_A, gets } from "./harness";
import { NAV_ITEMS, navFor, visibleNav } from "@/lib/nav";
import { enabledFeatures, FEATURES, type Feature } from "@/lib/edition";
import { PERMISSIONS } from "@/server/auth/rbac";
import { TablesScreen } from "@/features/backoffice/tables";
import { DiscountDialog } from "@/features/pos/components/DiscountDialog";
import { IntegrationsScreen } from "@/features/backoffice/integrations";
import type { OrderDTO } from "@/features/pos/types";

const router = { replace: vi.fn(), refresh: vi.fn(), push: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => "/", notFound: () => { throw new Error("NEXT_NOT_FOUND"); } }));

beforeEach(installFetch);
afterEach(teardown);

const ALL = new Set<string>(PERMISSIONS);
const desktop = new Set(enabledFeatures("desktop"));
const hosted = new Set(enabledFeatures("hosted"));
const app = path.join(process.cwd(), "src", "app");

describe("navigation", () => {
  it("the desktop menu leaves out exactly the deferred screens; the hosted menu is unchanged", () => {
    const deferred = NAV_ITEMS.filter((i) => i.feature).map((i) => i.href).sort();
    expect(deferred).toEqual(["/captain", "/customers/campaigns", "/customers/coupons", "/customers/feedback", "/customers/growth-settings", "/customers/loyalty", "/finance/aggregators", "/manager", "/settings/cloud-sync"]);
    const onDesktop = visibleNav(ALL, NAV_ITEMS, desktop).map((i) => i.href);
    for (const href of deferred) expect(onDesktop).not.toContain(href);
    expect(visibleNav(ALL, NAV_ITEMS, hosted)).toEqual(visibleNav(ALL));
  });

  it("every core desktop screen stays in the menu", () => {
    const onDesktop = new Set(visibleNav(ALL, NAV_ITEMS, desktop).map((i) => i.href));
    for (const href of ["/dashboard", "/pos", "/kitchen", "/tables", "/menu", "/recipes", "/inventory", "/inventory/ledger", "/procurement/purchase-orders", "/procurement/grns", "/master/vendors", "/customers", "/staff", "/finance/money-desk", "/finance", "/finance/payments", "/finance/drawer", "/analytics", "/analytics/menu-engineering", "/reports", "/exports", "/audit", "/settings/printers", "/settings/integrations", "/settings/terminals"]) {
      expect(onDesktop.has(href), href).toBe(true);
    }
  });

  it("a re-enabled feature comes back on the desktop", () => {
    const back = new Set(enabledFeatures("desktop", new Set<Feature>(["cloudSync"])));
    expect(visibleNav(ALL, NAV_ITEMS, back).map((i) => i.href)).toContain("/settings/cloud-sync");
  });

  it("every page under a deferred screen is owned by that screen's feature (gated() 404s it)", () => {
    const pages: string[] = [];
    const walk = (dir: string, segs: string[]) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.isDirectory()) walk(path.join(dir, e.name), [...segs, e.name]);
        else if (e.name === "page.tsx") pages.push("/" + segs.join("/"));
      }
    };
    walk(path.join(app, "(app)"), []);
    const deferred = NAV_ITEMS.filter((i) => i.feature);
    const under = pages.filter((p) => deferred.some((d) => p === d.href || p.startsWith(`${d.href}/`)));
    expect(under.length).toBeGreaterThanOrEqual(7);
    for (const p of under) expect(navFor(p.replace(/\[(\w+)\]/g, "x1"))?.feature, p).toBeDefined();
  });

  it("pages outside the back-office shell check their feature before anything else", () => {
    const expected: Array<[string, Feature]> = [
      ["captain/page.tsx", "mobileApps"], ["manager/page.tsx", "mobileApps"],
      ["t/[token]/layout.tsx", "guestQr"], ["o/[orderId]/page.tsx", "guestQr"], ["f/[token]/page.tsx", "guestQr"], ["r/[code]/page.tsx", "guestQr"], ["u/[token]/page.tsx", "guestQr"],
      ["(app)/tables/scan/page.tsx", "guestQr"],
    ];
    for (const [file, feature] of expected) expect(fs.readFileSync(path.join(app, file), "utf8"), file).toContain(`requireFeature("${feature}")`);
    // Every guest page lives under one of those (the layout covers /t/<token>/cart and /checkout).
    for (const dir of ["t", "o", "f", "r", "u"]) expect(fs.existsSync(path.join(app, dir))).toBe(true);
  });

  it("the feature list is closed: each switch is documented", () => {
    const doc = fs.readFileSync(path.join(process.cwd(), "docs", "archived-features.md"), "utf8");
    for (const f of FEATURES) expect(doc, f).toContain(`\`${f}\``);
  });
});

describe("Floors & tables", () => {
  const tables = [{ id: "t1", outletId: OUT_A, floorId: null, code: "T1", capacity: 4, status: "AVAILABLE", qrToken: "tok_1", floor: null }];

  it("RESTORA Desktop shows no QR codes, column or scanner, and never asks for them", async () => {
    state.routes = { "GET /api/master/tables": () => tables, "GET /api/master/floors": () => [] };
    renderAs(<TablesScreen />, ["outlet.manage", "master.view"], { desktop: true });
    const table = await screen.findByRole("table", { name: "Tables" });
    expect(within(table).getByText("T1")).toBeInTheDocument();
    expect(within(table).getByRole("button", { name: "Edit" })).toBeInTheDocument();
    expect(within(table).queryByRole("button", { name: "QR for T1" })).not.toBeInTheDocument();
    expect(within(table).queryByRole("columnheader", { name: "QR" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Scan QR/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Restaurant QR" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /New table/ })).toBeInTheDocument();
    expect(state.calls.filter((c) => c.path.includes("qr") || c.path.startsWith("/api/cloud"))).toEqual([]);
  });

  it("the hosted edition keeps them", async () => {
    state.routes = { "GET /api/master/tables": () => tables, "GET /api/master/floors": () => [], "GET /api/master/outlets/out-a/common-qr": () => ({ outletId: OUT_A, qrToken: null, guestUrl: null }) };
    renderAs(<TablesScreen />, ["outlet.manage", "master.view"]);
    const table = await screen.findByRole("table", { name: "Tables" });
    expect(within(table).getByRole("button", { name: "QR for T1" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Scan QR/ })).toBeInTheDocument();
    await waitFor(() => expect(gets("/api/master/outlets/out-a/common-qr")).toHaveLength(1));
    expect(gets("/api/cloud/qr")).toHaveLength(0);
  });
});

describe("POS discount", () => {
  const order = { id: "ord1", discount: "0.00" } as unknown as OrderDTO;

  it("without Growth the till offers the manual amount only and never calls the coupon API", async () => {
    state.routes = { "POST /api/orders/ord1/discount": () => ({}) };
    renderAs(<DiscountDialog order={order} coupons={false} onClose={() => undefined} onChanged={async () => undefined} />, ["order.discount"]);
    const dlg = await screen.findByRole("dialog", { name: "Order discount" });
    expect(within(dlg).queryByLabelText("Coupon code")).not.toBeInTheDocument();
    expect(within(dlg).getByLabelText("Discount amount (₹)")).toBeInTheDocument();
    expect(within(dlg).getByText("A manual amount off the whole order.")).toBeInTheDocument();
    expect(state.calls.filter((c) => c.path.startsWith("/api/growth"))).toEqual([]);
  });
});

describe("Integrations", () => {
  const route = () => ({ "GET /api/integrations": () => ({ connections: [], deployment: { payment: { provider: "mock", mode: "MOCK", configured: true }, mockProvidersAllowed: true } }) });

  it("RESTORA Desktop offers no payment gateway or ordering platform connection", async () => {
    state.routes = route();
    renderAs(<IntegrationsScreen />, ["integration.manage"], { desktop: true });
    await screen.findByRole("table", { name: "Connections" });
    expect(screen.queryByText("Payment gateway (deployment)")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /Connect/ }));
    const type = within(await screen.findByRole("dialog", { name: "Connect an integration" })).getByLabelText(/^Type/);
    const kinds = within(type).getAllByRole("option").map((o) => (o as HTMLOptionElement).value);
    expect(kinds).toEqual(["MESSAGING", "ACCOUNTING", "SHEETS"]);
  });

  it("the hosted edition offers every kind", async () => {
    state.routes = route();
    renderAs(<IntegrationsScreen />, ["integration.manage"]);
    expect(await screen.findByText("Payment gateway (deployment)")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /Connect/ }));
    const type = within(await screen.findByRole("dialog", { name: "Connect an integration" })).getByLabelText(/^Type/);
    expect(within(type).getAllByRole("option").map((o) => (o as HTMLOptionElement).value)).toEqual(["PAYMENT", "AGGREGATOR", "POS", "MESSAGING", "ACCOUNTING", "SHEETS"]);
  });
});
