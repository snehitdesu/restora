/**
 * RESTORA desktop with the real Coders' Cafe menu, end to end, on fresh isolated
 * data directories:
 *
 *  STARTER-001 existing install, empty menu (the state an install set up before
 *              the starter existed is in): the owner imports the Coders' Cafe
 *              data from Menu → Items — the same reviewed data as the first run
 *              (149 items, recipes, stock, suppliers; audit 2026-11-02 F1), with
 *              its import report; nothing that existed is changed.
 *  STARTER-002 first run with "Start with the Coders' Cafe menu": 8 categories,
 *              64 items, sizes, pizza add-ons, tables T01–T10; owner creates
 *              manager / chef / cashier through the real staff flow; guest QR
 *              ordering is deferred in RESTORA Desktop (docs/archived-features.md):
 *              no QR on the floor plan, Table 07's old link and its API are 404s
 *              and nothing is created. The guest orders with the staff:
 *              manager rings it up for T07 → KOT → chef cooks → cashier takes
 *              cash → bill, finance, analytics, audit: exactly one of each;
 *              RBAC per role.
 *
 * The owner works in the Electron window; the other devices are Chromium
 * browsers pointed at the desktop app's own loopback server (the same machine,
 * which is the only place a desktop QR resolves: the server binds 127.0.0.1).
 */
import { test, expect, chromium, _electron as electron, type Browser, type ElectronApplication, type Page } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const EXE = process.env.AHAROS_DESKTOP_EXE ? path.resolve(process.env.AHAROS_DESKTOP_EXE) : undefined;
const OWNER = { name: "Cafe Owner", email: "owner@coderscafe.example", password: "Coders#Cafe2026" };
const STAFF = {
  manager: { name: "Cafe Manager", email: "manager@coderscafe.example", password: "Floor#Lead2026x", role: "MANAGER" },
  chef: { name: "Cafe Chef", email: "chef@coderscafe.example", password: "Tandoor#Fire26", role: "KITCHEN" },
  cashier: { name: "Cafe Cashier", email: "cashier@coderscafe.example", password: "Till#Drawer26x", role: "CASHIER" },
} as const;
const inr = (n: number) => `₹${n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const dirs: string[] = [];

async function launch(dataDir: string): Promise<ElectronApplication> {
  const env = { ...process.env, AHAROS_DATA_DIR: dataDir } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  return EXE ? electron.launch({ executablePath: EXE, env }) : electron.launch({ args: [path.join("build", "desktop", "app")], env });
}
async function windowWhere(app: ElectronApplication, pred: (url: string) => boolean, timeout = 120_000): Promise<Page> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    for (const w of app.windows()) if (!w.isClosed() && pred(w.url())) return w;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`No window matched within ${timeout} ms`);
}
const isApp = (u: string) => u.startsWith("http://localhost:");
type Res<T = unknown> = { status: number; body: { ok: boolean; data: T; error?: { code: string; message: string } } | null };
function api<T = unknown>(page: Page, method: string, url: string, body?: unknown): Promise<Res<T>> {
  return page.evaluate(
    async ([m, u, b]) => {
      const r = await fetch(u as string, { method: m as string, headers: b ? { "content-type": "application/json" } : {}, body: b ? JSON.stringify(b) : undefined });
      return { status: r.status, body: await r.json().catch(() => null) };
    },
    [method, url, body] as const
  ) as Promise<Res<T>>;
}
async function ok<T>(page: Page, method: string, url: string, body?: unknown): Promise<T> {
  const r = await api<T>(page, method, url, body);
  expect(r.status, `${method} ${url}: ${JSON.stringify(r.body?.error)}`).toBe(200);
  return r.body!.data;
}
const goto = (page: Page, p: string) => page.goto(new URL(p, page.url()).href);

async function signIn(page: Page, email: string, password: string) {
  await expect(page).toHaveURL(/\/login/);
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}
async function login(page: Page, email: string, password: string) {
  await signIn(page, email, password);
  await expect(page).toHaveURL(/\/dashboard$/);
}

/** Onboarding (lib/auth/setupCheck.ts): an owner whose restaurant is not set up is sent to /setup; "Complete setup" ends it. */
async function completeOnboarding(page: Page) {
  await expect(page).toHaveURL(/\/setup(\?|$)/);
  // The setup screen is a step-by-step wizard opening on "1. Menu"; completion lives on its last step.
  const finish = page.getByRole("tablist", { name: "Setup steps" }).getByRole("tab", { name: "5. Finish" });
  await finish.click();
  await expect(finish).toHaveAttribute("aria-selected", "true");
  await page.getByRole("button", { name: "Complete setup" }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByRole("button", { name: "Complete setup" })).toHaveCount(0);
}

/** First-run wizard, as an operator fills it. */
async function setUp(app: ElectronApplication, starter: boolean): Promise<Page> {
  // V6 increment 16: a brand-new install first chooses local or cloud.
  const modePage = await windowWhere(app, (u) => u.endsWith("/static/mode.html"));
  await modePage.getByRole("button", { name: /Local restaurant on this computer/ }).click();
  const setup = await windowWhere(app, (u) => u.endsWith("/static/setup.html"));
  await setup.getByRole("button", { name: /Set up a new restaurant/ }).click();
  await setup.getByLabel("Organization name").fill("Coders' Cafe");
  await setup.getByLabel("Outlet name").fill("Coders' Cafe");
  await setup.getByLabel("Outlet code").fill("cc01");
  const box = setup.getByRole("checkbox", { name: /Start with the Coders' Cafe menu/ });
  await expect(box).toBeChecked(); // first run imports the Coders' Cafe data unless the operator unticks it
  if (!starter) await box.uncheck();
  await setup.getByRole("button", { name: "Continue" }).click();
  await setup.getByLabel("Full name").fill(OWNER.name);
  await setup.getByLabel("Email").fill(OWNER.email);
  await setup.getByLabel("Password", { exact: true }).fill(OWNER.password);
  await setup.getByLabel("Repeat password").fill(OWNER.password);
  await setup.getByRole("button", { name: "Create restaurant" }).click();
  await expect(setup.getByRole("heading", { name: "RESTORA is ready" })).toBeVisible({ timeout: 60_000 });
  await expect(setup.getByRole("alert")).toBeHidden(); // no "menu was not imported" warning
  await setup.getByLabel(/I have printed or written down these codes/).check(); // recovery codes are shown once
  await setup.getByRole("button", { name: "Open RESTORA" }).click();
  const page = await windowWhere(app, isApp);
  await signIn(page, OWNER.email, OWNER.password);
  // With the starter menu the restaurant is ready (first run completed setup): straight to the dashboard.
  // Without it the restaurant is new: the owner is sent to onboarding first.
  await expect(page).toHaveURL(starter ? /\/dashboard$/ : /\/setup\?next=%2Fdashboard$/);
  return page;
}

type MenuRow = { id: string; name: string; variants: unknown[]; modifierGroups: Array<{ group: { name: string } }> };

/** The owner's Coders' Cafe data (services/codersCafeData.ts), from the first run or the Menu screen: every priced line is an item. */
async function expectCodersCafeData(page: Page) {
  const items = await ok<Array<MenuRow & { price: string; taxPct: string }>>(page, "GET", "/api/menu");
  expect(items).toHaveLength(149);
  expect((await ok<unknown[]>(page, "GET", "/api/menu/categories")).length).toBe(16);
  const byName = new Map(items.map((i) => [i.name, i]));
  for (const [n, price] of [["Loaded Veg Nachos", 150], ["Veg Arrabbiata Penne", 185], ["Classic Fries (Medium)", 95], ["Americano", 140]] as const) {
    expect(Number(byName.get(n)?.price), n).toBe(price);
    expect(Number(byName.get(n)?.taxPct), n).toBe(5);
  }
  await goto(page, "/menu");
  // 149 items span several pages of the table: find the dish the way staff do, with the screen's search.
  await page.getByPlaceholder("Search name or POS code…").fill("Loaded Veg Nachos");
  await expect(page.getByRole("table", { name: "Menu items" }).getByText("Loaded Veg Nachos")).toBeVisible();
  await expect(page.getByRole("button", { name: /Import the Coders' Cafe/ })).toHaveCount(0);
}

test.describe.configure({ mode: "serial" });
test.afterAll(() => {
  if (!process.env.AHAROS_KEEP_E2E_DATA) for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

test("STARTER-001 existing install with an empty menu: the owner imports the Coders' Cafe data; existing data is kept", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aharos starter existing-"));
  dirs.push(dir);
  const app = await launch(dir);
  try {
    const page = await setUp(app, false);
    const outletId = (await ok<{ access: { outletIds: string[] } }>(page, "GET", "/api/auth/me")).access.outletIds[0];
    await ok(page, "POST", "/api/master/tables", { outletId, code: "E5", capacity: 2 }); // like the reported install

    await goto(page, "/menu");
    await expect(page.getByText("No menu items yet")).toBeVisible();
    // The offer describes the reviewed data from the server's preview (not the old 64-item board menu).
    await expect(page.getByText(/149 menu items in 16 categories/)).toBeVisible();
    await page.getByRole("button", { name: "Import the Coders' Cafe data" }).click();
    await page.getByRole("dialog", { name: /Import the Coders' Cafe data/ }).getByRole("button", { name: "Import data" }).click();
    const report = page.getByRole("table", { name: "Import report" });
    await expect(report.getByRole("row", { name: /Menu items 149 0 0 0 0/ })).toBeVisible();
    await expect(report.getByRole("row", { name: /Tables 10 0 0 0 0/ })).toBeVisible();
    await expectCodersCafeData(page);

    const tables = await ok<Array<{ code: string; guestUrl: string | null }>>(page, "GET", `/api/master/tables?outletId=${outletId}`);
    expect(tables.map((t) => t.code).sort()).toEqual(["E5", "T01", "T02", "T03", "T04", "T05", "T06", "T07", "T08", "T09", "T10"]);
    // A second import creates nothing (every record already there is skipped): it never duplicates a menu.
    const again = await ok<{ imported: boolean; report: { records: Record<string, { created: number }> } }>(page, "POST", "/api/menu/starter", { outletId });
    expect(again.imported).toBe(false);
    expect(Object.values(again.report.records).every((r) => r.created === 0)).toBe(true);
    expect((await ok<unknown[]>(page, "GET", "/api/menu")).length).toBe(149);

    // Importing the data does not finish onboarding (completion is the owner's decision): the dashboard still sends
    // the owner to /setup, whose "Complete setup" (POST /api/setup/complete) ends it.
    expect((await ok<{ setupCompleted: boolean; menuItems: number }>(page, "GET", "/api/setup/status"))).toMatchObject({ setupCompleted: false, menuItems: 149 });
    await goto(page, "/dashboard");
    await expect(page).toHaveURL(/\/setup\?next=%2Fdashboard$/);
    await completeOnboarding(page);
    expect((await ok<{ setupCompleted: boolean }>(page, "GET", "/api/setup/status")).setupCompleted).toBe(true);
    await goto(page, "/dashboard");
    await expect(page).toHaveURL(/\/dashboard$/);
  } finally {
    await app.close();
  }
});

test("STARTER-002 first run with the Coders' Cafe menu: guest QR deferred (Table 07 link 404, nothing created) → staff order → KOT → kitchen → cash → bill, finance, analytics; every role", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aharos starter fresh-"));
  dirs.push(dir);
  const app = await launch(dir);
  let browser: Browser | undefined;
  try {
    const owner = await setUp(app, true); // signed in straight to /dashboard: first run completed setup
    expect(await ok<{ setupCompleted: boolean; menuItems: number }>(owner, "GET", "/api/setup/status")).toMatchObject({ setupCompleted: true, menuItems: 149 });
    await expectCodersCafeData(owner);
    const origin = new URL(owner.url()).origin;
    const outletId = (await ok<{ access: { outletIds: string[] } }>(owner, "GET", "/api/auth/me")).access.outletIds[0];

    // Tables T01–T10, each with its own (dormant) QR token.
    const tables = await ok<Array<{ id: string; code: string; qrToken: string | null }>>(owner, "GET", `/api/master/tables?outletId=${outletId}`);
    expect(tables.map((t) => t.code).sort()).toEqual(["T01", "T02", "T03", "T04", "T05", "T06", "T07", "T08", "T09", "T10"]);
    expect(new Set(tables.map((t) => t.qrToken)).size).toBe(10); // each table its own QR
    const t07 = tables.find((t) => t.code === "T07")!;
    expect(t07.qrToken).toMatch(/^[A-Za-z0-9_-]{20,}$/);
    // Guest QR ordering is deferred in RESTORA Desktop (docs/archived-features.md): the tokens stay in the
    // database untouched, but the floor plan offers no QR code and no scanner.
    await goto(owner, "/tables");
    await expect(owner.getByRole("table", { name: "Tables" }).getByText("T07")).toBeVisible();
    await expect(owner.getByRole("button", { name: /^QR for / })).toHaveCount(0);
    await expect(owner.getByRole("link", { name: /Scan QR/ })).toHaveCount(0);
    const t07Link = `${origin}/t/${t07.qrToken}`;

    // Staff through the real flow: step-up confirmation, one-time setup link, own password.
    expect((await api(owner, "POST", "/api/auth/reauth", { password: OWNER.password, scope: "staff.manage" })).status).toBe(200);
    for (const s of Object.values(STAFF)) {
      const created = await ok<{ setup: { token: string } }>(owner, "POST", "/api/staff", { name: s.name, email: s.email, role: s.role, outletId });
      await ok(owner, "POST", "/api/auth/password/complete", { token: created.setup.token, password: s.password });
    }

    browser = await chromium.launch();
    const device = async (who: keyof typeof STAFF) => {
      const ctx = await browser!.newContext({ baseURL: origin, viewport: { width: 1440, height: 900 } });
      const p = await ctx.newPage();
      await p.goto("/login");
      await login(p, STAFF[who].email, STAFF[who].password);
      return p;
    };
    const manager = await device("manager");
    const chef = await device("chef");
    const cashier = await device("cashier");

    // RBAC per role (server-side, not just hidden buttons).
    expect((await api(chef, "GET", `/api/finance/payments?outletId=${outletId}`)).status).toBe(403);
    expect((await api(cashier, "POST", "/api/menu/starter", { outletId })).status).toBe(403);
    expect((await api(cashier, "POST", "/api/menu/items", { name: "Hack", price: 1 })).status).toBe(403);
    expect((await api(cashier, "GET", `/api/audit?outletId=${outletId}`)).status).toBe(403);
    expect((await api(manager, "GET", `/api/orders?outletId=${outletId}`)).status).toBe(200);
    expect((await api(manager, "POST", "/api/staff", { name: "X", email: "x@example.com", role: "OWNER" })).status).toBe(403);
    for (const [p, path] of [[chef, "/kitchen"], [cashier, "/pos"], [manager, "/pos"]] as const) {
      expect((await p.goto(path))?.status(), path).toBe(200);
      await expect(p.getByText(/Something went wrong/i)).toHaveCount(0);
    }

    const before = await ok<{ orders: number; revenue: number }>(owner, "GET", `/api/analytics/sales-summary?outletId=${outletId}`);

    // Table 07's old guest link, opened on this computer (the only place a desktop link ever resolved): the
    // storefront and its API are plain 404s, however the order is asked for (pay at the counter, or online),
    // and nothing is created.
    const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const guest = await phone.newPage();
    expect((await guest.goto(t07Link))?.status()).toBe(404);
    expect((await api(guest, "GET", `/api/qr/t/${t07.qrToken}`)).status).toBe(404);
    const menuItems = await ok<MenuRow[]>(owner, "GET", "/api/menu");
    const lines = ["Loaded Veg Nachos", "Veg Arrabbiata Penne"].map((n) => ({ menuItemId: menuItems.find((i) => i.name === n)!.id, qty: 1 }));
    for (const paymentMethod of ["CASH", "ONLINE"] as const) {
      const r = await guest.evaluate(
        async ([u, b, k]) => {
          const res = await fetch(u, { method: "POST", headers: { "content-type": "application/json", "idempotency-key": k }, body: JSON.stringify(b) });
          return { status: res.status, body: (await res.json().catch(() => null)) as { error?: { code: string } } | null };
        },
        [`/api/qr/t/${t07.qrToken}/orders`, { items: lines, paymentMethod }, `starter-002-${paymentMethod.toLowerCase()}`] as const
      );
      expect(r.status, paymentMethod).toBe(404);
    }
    expect((await ok<{ items: unknown[] }>(owner, "GET", `/api/orders?outletId=${outletId}&tableId=${t07.id}`)).items).toHaveLength(0);

    // So the guest orders with the staff: the manager rings it up for T07 at the POS and sends it to the kitchen.
    await manager.goto("/pos");
    await manager.getByRole("button", { name: /Choose table|^Table / }).first().click();
    const choose = manager.getByRole("dialog", { name: "Choose table" });
    await choose.getByRole("button", { name: /^Table T07,/ }).click();
    await expect(choose).toBeHidden();
    await manager.getByRole("button", { name: `Loaded Veg Nachos, ${inr(150)}` }).click();
    await manager.getByRole("button", { name: `Veg Arrabbiata Penne, ${inr(185)}` }).click();
    const created = manager.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/orders");
    await manager.getByRole("button", { name: "Send to kitchen" }).click();
    const orderId = ((await (await created).json()) as { data: { id: string } }).data.id;
    const sent = await ok<{ status: string; source: string; total: string; kots: unknown[] }>(owner, "GET", `/api/orders/${orderId}`);
    expect([sent.status, sent.source, Number(sent.total), sent.kots.length]).toEqual(["SENT", "POS", 351.75, 1]);

    // Chef: KDS accept → start → ready → served.
    await chef.goto("/kitchen");
    const ticket = chef.getByRole("article", { name: /Table T07$/ });
    await expect(ticket).toContainText("Loaded Veg Nachos");
    await expect(ticket).toContainText("Veg Arrabbiata Penne");
    for (const b of ["Accept", "Start", "Ready", "Served"]) await ticket.getByRole("button", { name: b }).click();
    await expect(ticket).toHaveCount(0);

    // The chef cannot take money for it (server-side permission), even for a real order.
    expect((await api(chef, "POST", "/api/payments", { orderId, method: "CASH", amount: 351.75 })).status).toBe(403);

    // Cashier takes the cash at the POS.
    await cashier.goto("/pos");
    await cashier.getByRole("button", { name: /Choose table|^Table / }).first().click();
    await cashier.getByRole("dialog", { name: "Choose table" }).getByRole("button", { name: /^Table T07,/ }).click();
    await cashier.getByRole("button", { name: "Pay", exact: true }).click();
    const pay = cashier.getByRole("dialog", { name: "Take payment" });
    await pay.getByLabel("Cash received").fill("400");
    await expect(pay.getByText(`Change to return: ${inr(48.25)}`)).toBeVisible();
    await pay.getByRole("button", { name: `Charge ${inr(351.75)}` }).click();
    await expect(pay.getByText("Paid in full")).toBeVisible();
    await pay.getByRole("button", { name: "Done" }).click();

    // Exactly one order / payment / KOT / invoice / finance row; analytics moved by the total; audited.
    const o = await ok<{ status: string; total: string; invoiceNo: string | null; payments: Array<{ method: string; status: string; amount: string }>; kots: unknown[] }>(owner, "GET", `/api/orders/${orderId}`);
    expect(o.status).toBe("PAID");
    expect((await ok<{ items: Array<{ id: string }> }>(owner, "GET", `/api/orders?outletId=${outletId}&tableId=${t07.id}`)).items.map((x) => x.id)).toEqual([orderId]);
    expect(Number(o.total)).toBe(351.75);
    expect(o.payments.filter((p) => p.status === "SUCCESS").map((p) => [p.method, Number(p.amount)])).toEqual([["CASH", 351.75]]);
    expect(o.kots).toHaveLength(1);
    expect(o.invoiceNo).toBeTruthy();
    const fin = await ok<{ items: Array<{ status: string; amount: number; method: string }> }>(owner, "GET", `/api/finance/payments?outletId=${outletId}&orderId=${orderId}`);
    expect(fin.items.filter((p) => p.status === "SUCCESS").map((p) => [p.method, p.amount])).toEqual([["CASH", 351.75]]);
    const after = await ok<{ orders: number; revenue: number }>(owner, "GET", `/api/analytics/sales-summary?outletId=${outletId}`);
    expect(after.orders - before.orders).toBe(1);
    expect(Math.round((after.revenue - before.revenue) * 100) / 100).toBe(351.75);
    expect((await ok<{ items: unknown[] }>(owner, "GET", `/api/audit?entityType=Order&entityId=${orderId}`)).items.length).toBeGreaterThanOrEqual(1);
    // A second charge on the settled order is refused by the server.
    expect((await api(cashier, "POST", "/api/payments", { orderId, method: "CASH", amount: 351.75 })).status).toBe(422);

    // Owner back office on the real data.
    for (const p of ["/dashboard", "/pos", "/kitchen", "/menu", "/tables", "/finance", "/analytics", "/reports"]) {
      expect((await goto(owner, p))?.status(), p).toBe(200);
      await expect(owner.getByText(/Something went wrong/i)).toHaveCount(0);
    }
  } finally {
    await browser?.close();
    await app.close();
  }
});
