// @vitest-environment jsdom
/**
 * Stage A5: the screens match the server's authorization, for real people.
 *
 * Every shell here is built from real memberships by the server's own code (harness.renderAsRole:
 * context.contextFromMemberships + lib/auth/shellPermissions over the rbac registry), and staff screens read the real
 * role matrix (grants.buildRoleMatrix). No hand-written permission table, no organization-wide flag.
 * The server-side refusals behind each of these are in tests/api/stage-a5-policy.test.ts.
 */
import "@testing-library/jest-dom/vitest";
import fs from "node:fs";
import path from "node:path";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { state, installFetch, teardown, renderAsRole, roleMatrixFor, shellFor, posts, gets, setValue, OUT_A, OUT_B, ME, PERSONAS, type Persona } from "./harness";
import { NAV_ITEMS, visibleNav } from "@/lib/nav";
import { OWNER_ONLY } from "@/server/auth/rbac";
import { MenuItemDetail } from "@/features/backoffice/menu";
import { RecipesScreen, RecipeDetail } from "@/features/backoffice/recipes";
import { VendorDetail } from "@/features/backoffice/master";
import { OutletsScreen } from "@/features/backoffice/admin";
import { CustomersScreen } from "@/features/backoffice/crm";
import { LoyaltyScreen } from "@/features/backoffice/growthLoyalty";
import { TeamScreen, AttendanceScreen, LeaveScreen, TasksScreen } from "@/features/backoffice/staff";
import { RosterScreen } from "@/features/backoffice/staffOps";
import { ProcurementQueueScreen } from "@/features/backoffice/procurementQueue";

const router = { replace: vi.fn(), refresh: vi.fn(), push: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => "/" }));

beforeEach(() => { installFetch(); router.push.mockReset(); });
afterEach(teardown);

const at = "2026-11-03T10:00:00.000Z";
const ALL: Persona[] = Object.keys(PERSONAS) as Persona[];
const nav = (p: Persona) => new Set(visibleNav(new Set(shellFor(p).permissions)).map((i) => i.href));

describe("shell permissions come from real roles and the server's scope rules", () => {
  it("Owner-only permissions reach only the Owner's shell", () => {
    for (const p of ALL) {
      const s = shellFor(p);
      for (const perm of OWNER_ONLY) expect(s.orgPermissions.includes(perm) || s.permissions.includes(perm), `${p} ${perm}`).toBe(p === "OWNER");
    }
  });

  it("the shared catalogue: a one-outlet Manager edits it, a Manager of one outlet among several does not", () => {
    const one = shellFor("MANAGER_ONE_OUTLET"), multi = shellFor("MANAGER_MULTI_OUTLET");
    for (const p of ["master.manage", "vendor.manage", "recipe.manage"] as const) {
      expect(one.orgPermissions, p).toContain(p);
      expect(multi.orgPermissions, p).not.toContain(p);
      expect(multi.permissions, `${p} still held at its own outlet`).toContain(p);
    }
    expect(shellFor("AREA_MANAGER_OUTLET").orgPermissions).not.toContain("master.manage");
    expect(shellFor("AREA_MANAGER_ORG").orgPermissions).toContain("master.manage");
  });

  it("the Manager schedules staff but never administers accounts; the organization-wide flag is display only", () => {
    for (const p of ["MANAGER_ONE_OUTLET", "MANAGER_MULTI_OUTLET"] as const) {
      const s = shellFor(p);
      expect(s.permissions).toContain("staff.schedule");
      expect(s.permissions).not.toContain("staff.manage");
      expect(s.accessScope).toBe("outlets");
      expect(s).not.toHaveProperty("orgWide");
    }
    expect(shellFor("OWNER").accessScope).toBe("organization");
  });

  it("no frontend file decides anything from an organization-wide flag (regression guard)", () => {
    const roots = ["src/features", "src/components", "src/lib", "src/app"].map((r) => path.join(process.cwd(), r));
    const hits: string[] = [];
    const walk = (d: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) { if (!p.includes(`${path.sep}app${path.sep}api`)) walk(p); continue; }
        if (!/\.(ts|tsx)$/.test(e.name)) continue;
        fs.readFileSync(p, "utf8").split(/\r?\n/).forEach((l, i) => { if (/\borgWide\b|\bisOrgWide\b/.test(l)) hits.push(`${path.relative(process.cwd(), p)}:${i + 1}: ${l.trim()}`); });
      }
    };
    roots.forEach(walk);
    // The shell computes accessScope (display) and the outlet list from the context on the server side; nothing else.
    expect(hits.filter((h) => !h.startsWith(path.join("src", "lib", "auth")))).toEqual([]);
  });
});

describe("navigation matches what each person can open", () => {
  it("Team (staff accounts) only for staff administration; roster, attendance and leave for everyone", () => {
    expect(nav("OWNER").has("/staff")).toBe(true);
    for (const p of ["MANAGER_ONE_OUTLET", "MANAGER_MULTI_OUTLET", "CASHIER", "KITCHEN"] as const) {
      expect(nav(p).has("/staff"), p).toBe(false);
      for (const h of ["/staff/roster", "/staff/attendance", "/staff/leave"]) expect(nav(p).has(h), `${p} ${h}`).toBe(true);
    }
  });

  it("no navigation entry opens onto a refused request: menu engineering needs recipe.view too; a supplier lookup is only asked by someone who may read suppliers (Stage A qualification)", async () => {
    expect(nav("ACCOUNTANT").has("/analytics/menu-engineering")).toBe(false); // reports.view without recipe.view
    expect(nav("MANAGER_ONE_OUTLET").has("/analytics/menu-engineering")).toBe(true);
    state.routes = { "GET /api/procurement/queue": () => ({ items: [], nextCursor: null, counts: {} }) };
    renderAsRole(<ProcurementQueueScreen />, "KITCHEN");
    await waitFor(() => expect(gets("/api/procurement/queue").length).toBeGreaterThan(0));
    expect(gets("/api/master/vendors")).toHaveLength(0); // the kitchen raises indents but does not hold vendor.view
  });

  it("outlet structure, organization settings, setup and staff accounts are not on the Accountant's or the Manager's menu; the Owner has them (T4e, Stage A6)", () => {
    for (const p of ["ACCOUNTANT", "CASHIER"] as const) for (const h of ["/settings/outlets", "/settings/organization", "/setup", "/staff", "/settings/purchasing"]) expect(nav(p).has(h), `${p} ${h}`).toBe(false);
    for (const h of ["/setup", "/staff", "/settings/purchasing"]) expect(nav("MANAGER_ONE_OUTLET").has(h), h).toBe(false);
    expect(nav("MANAGER_ONE_OUTLET").has("/settings/outlets")).toBe(true); // contact details and hours; structure is refused (outlet dialog test)
    for (const h of ["/settings/outlets", "/settings/organization", "/setup", "/staff", "/settings/purchasing", "/audit"]) expect(nav("OWNER").has(h), h).toBe(true);
  });

  it("Reports only for someone who can open a report; Segments only for the Owner; customer lookup for counter staff", () => {
    expect(nav("CAPTAIN").has("/reports")).toBe(false); // customer.view opens no report
    for (const p of ["OWNER", "MANAGER_ONE_OUTLET", "ACCOUNTANT", "STORE"] as const) expect(nav(p).has("/reports"), p).toBe(true);
    // V6 B-11: the cashier's only report access came from finance.view, which the till no longer holds.
    expect(nav("CASHIER").has("/reports")).toBe(false);
    for (const p of ALL) expect(nav(p).has("/customers/segments"), p).toBe(p === "OWNER");
    for (const p of ["MANAGER_ONE_OUTLET", "CASHIER", "CAPTAIN"] as const) expect(nav(p).has("/customers"), p).toBe(true);
    expect(NAV_ITEMS.find((i) => i.href === "/reports")!.anyOf).not.toContain("customer.view");
  });
});

describe("staff scheduling is the Manager's (staff.schedule)", () => {
  it("the Manager loads the outlet roster and adds shifts; a cashier sees only their own shifts", async () => {
    state.routes = { "GET /api/staff/roster": () => ({ outletId: OUT_A, from: "2026-11-02", days: [{ date: "2026-11-02", shifts: [] }], people: [] }), "GET /api/staff/my-shifts": () => [] };
    const m = renderAsRole(<RosterScreen />, "MANAGER_ONE_OUTLET");
    expect(await screen.findByRole("button", { name: /New shift/ })).toBeInTheDocument();
    await waitFor(() => expect(gets("/api/staff/roster")).toHaveLength(1));
    m.unmount();
    state.calls = [];
    renderAsRole(<RosterScreen />, "CASHIER");
    expect(await screen.findByText("Your upcoming shifts")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /New shift/ })).toBeNull();
    expect(gets("/api/staff/roster")).toHaveLength(0);
  });

  it("the Manager sees the outlet's attendance and decides its leave", async () => {
    state.routes = { "GET /api/staff/attendance": () => ({ items: [], nextCursor: null }), "GET /api/staff/leave": () => ({ items: [], nextCursor: null }) };
    const a = renderAsRole(<AttendanceScreen />, "MANAGER_ONE_OUTLET");
    expect(await screen.findByRole("tab", { name: "This outlet" })).toBeInTheDocument();
    a.unmount();
    renderAsRole(<LeaveScreen />, "MANAGER_ONE_OUTLET");
    expect(await screen.findByRole("tab", { name: "This outlet" })).toBeInTheDocument();
    await waitFor(() => expect(gets("/api/staff/leave").some((c) => c.query.get("outletId") === OUT_A && c.query.get("status") === "PENDING")).toBe(true));
  });

  it("the Manager assigns tasks to named people (the team list is scheduling data)", async () => {
    state.routes = { "GET /api/staff": () => ({ items: [], nextCursor: null }), "GET /api/staff/tasks": () => ({ items: [], nextCursor: null }) };
    renderAsRole(<TasksScreen />, "MANAGER_ONE_OUTLET");
    await waitFor(() => expect(gets("/api/staff")).toHaveLength(1));
  });
});

describe("staff accounts and role assignment (staff administration)", () => {
  const team = { items: [{ id: ME, email: "a@x", name: "Asha", phone: null, active: true, lastLoginAt: null, memberships: [] }, { id: "u2", email: "b@x", name: "Bala", phone: null, active: true, lastLoginAt: null, memberships: [{ id: "m1", role: "CASHIER", outletId: OUT_A }] }], nextCursor: null };
  const open = async (persona: Persona) => {
    state.routes = { "GET /api/staff/roles": () => roleMatrixFor(persona), "GET /api/staff": () => team, "GET /api/staff/assignment-issues": () => [], "POST /api/staff": () => ({ id: "u9", email: "n@x", name: "N", setup: { token: "t", purpose: "SETUP", expiresAt: at } }) };
    renderAsRole(<TeamScreen />, persona);
    await screen.findByRole("table", { name: "Staff" });
    await userEvent.click(screen.getByRole("button", { name: /Add staff/ }));
    return screen.findByRole("dialog", { name: "Add staff member" });
  };
  const scopes = (d: HTMLElement) => within(within(d).getByLabelText("Scope")).queryAllByRole("option").map((o) => o.textContent);

  it("each role offers only its valid scopes: Owner / Admin organization-wide, outlet roles an outlet, Area manager either", async () => {
    const d = await open("OWNER");
    await userEvent.selectOptions(within(d).getByLabelText("Role"), "OWNER");
    expect(scopes(d)).toEqual(["Organization-wide (all outlets)"]);
    await userEvent.selectOptions(within(d).getByLabelText("Role"), "CASHIER");
    expect(scopes(d)).toEqual(["Andheri (A1)", "Bandra (B1)"]);
    await userEvent.selectOptions(within(d).getByLabelText("Role"), "AREA_MANAGER");
    expect(scopes(d)).toEqual(["Organization-wide (all outlets)", "Andheri (A1)", "Bandra (B1)"]);
  });

  it("an Admin cannot grant Owner or Admin; the chosen outlet role is sent with its outlet, an organization role without one", async () => {
    const d = await open("ADMIN");
    const role = within(d).getByLabelText("Role");
    expect(within(role).queryByRole("option", { name: /^Owner/ })).toBeNull();
    expect(within(role).queryByRole("option", { name: /^Admin/ })).toBeNull();
    await userEvent.type(within(d).getByLabelText(/^Name/), "New");
    await userEvent.type(within(d).getByLabelText(/^Email/), "new@x.test");
    await userEvent.selectOptions(role, "CASHIER");
    await userEvent.selectOptions(within(d).getByLabelText("Scope"), OUT_B);
    await userEvent.click(within(d).getByRole("button", { name: "Add" }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0].body).toMatchObject({ role: "CASHIER", outletId: OUT_B });
  });

  it("'This person will be able to…' states the scope, sensitive powers, conditions and what the role cannot do", async () => {
    const d = await open("OWNER");
    await userEvent.selectOptions(within(d).getByLabelText("Role"), "MANAGER");
    const summary = within(d).getByTestId("permission-summary");
    expect(summary).toHaveTextContent("This person will be able to…");
    expect(summary).toHaveTextContent("Andheri only");
    expect(summary).toHaveTextContent("Run shifts: roster, attendance, leave decisions and the team list");
    expect(summary).toHaveTextContent("Set this outlet's own selling price for a dish");
    expect(summary).toHaveTextContent(/Sensitive/);
    expect(summary).toHaveTextContent(/Only while they hold it at every outlet/); // two outlets: the shared-catalogue condition
    const cannot = within(summary).getByText("Cannot:").parentElement!;
    expect(cannot).toHaveTextContent("Create staff accounts, assign roles");
    expect(cannot).toHaveTextContent(/Approve or re-activate suppliers.*\(Owner only\)/);
    expect(cannot).toHaveTextContent(/Approve, activate and retire production recipe versions.*\(Owner only\)/);
    expect(cannot).toHaveTextContent(/See and download the whole customer and loyalty lists.*\(Owner only\)/);
  });
});

describe("assignment issues on the Team page", () => {
  const issue = (over = {}) => ({ membershipId: "bad1", userId: "u7", userName: "Dev", email: "d@x", role: "CASHIER", outletId: null, outletName: null, problem: "OUTLET_ROLE_WITHOUT_OUTLET", message: "Cashier works at an outlet, but this assignment names none, so it grants no access. Choose the outlet.", remedies: { chooseOutletIds: [OUT_A, OUT_B], makeOrganizationWide: false }, self: false, ...over });
  const show = async (issues: unknown[]) => {
    state.routes = { "GET /api/staff/roles": () => roleMatrixFor("OWNER"), "GET /api/staff": () => ({ items: [], nextCursor: null }), "GET /api/staff/assignment-issues": () => issues, "POST /api/staff/memberships": () => ({}), "DELETE /api/staff/memberships/bad1": () => ({}) };
    renderAsRole(<TeamScreen />, "OWNER");
    return screen.findByTestId("assignment-issues");
  };

  it("explains the problem and fixes it by giving the chosen outlet, then removing the broken assignment", async () => {
    const list = await show([issue()]);
    expect(list).toHaveTextContent("grants no access");
    await userEvent.selectOptions(within(list).getByLabelText("Outlet for Dev"), OUT_B);
    await userEvent.click(within(list).getByRole("button", { name: "Choose outlet" }));
    await waitFor(() => expect(posts()).toHaveLength(2));
    expect(posts()[0]).toMatchObject({ method: "POST", path: "/api/staff/memberships", body: { userId: "u7", role: "CASHIER", outletId: OUT_B } });
    expect(posts()[1]).toMatchObject({ method: "DELETE", path: "/api/staff/memberships/bad1" });
    expect(within(list).queryByRole("button", { name: "Make organization-wide" })).toBeNull();
  });

  it("offers 'Make organization-wide' only where the server allows it, and nothing on your own access", async () => {
    const list = await show([issue({ role: "ADMIN", outletId: OUT_A, problem: "ORG_ROLE_AT_OUTLET", message: "Admin is an organization-wide role", remedies: { chooseOutletIds: [], makeOrganizationWide: true } }), issue({ membershipId: "bad2", userName: "Me", userId: ME, self: true, remedies: { chooseOutletIds: [], makeOrganizationWide: false } })]);
    await userEvent.click(within(list).getByRole("button", { name: "Make organization-wide" }));
    await waitFor(() => expect(posts()).toHaveLength(2));
    expect(posts()[0].body).toEqual({ userId: "u7", role: "ADMIN" }); // no outletId: organization-wide
    expect(list).toHaveTextContent("This is your own access");
    expect(within(list).getAllByRole("button")).toHaveLength(1);
  });

  it("shows nothing when every assignment works", async () => {
    state.routes = { "GET /api/staff/roles": () => roleMatrixFor("OWNER"), "GET /api/staff": () => ({ items: [], nextCursor: null }), "GET /api/staff/assignment-issues": () => [] };
    renderAsRole(<TeamScreen />, "OWNER");
    await screen.findByRole("table", { name: "Staff" });
    await waitFor(() => expect(gets("/api/staff/assignment-issues")).toHaveLength(1));
    expect(screen.queryByTestId("assignment-issues")).toBeNull();
  });
});

describe("menu: outlet price and availability for the Manager; the organization menu for the Owner", () => {
  const item = { id: "m1", name: "Paneer Tikka", description: null, categoryId: "c1", category: { id: "c1", name: "Starters" }, price: "250", taxPct: "5", station: "KITCHEN", posCode: "PT", isVeg: true, active: true, soldOut: false, variants: [], modifierGroups: [], outletOverrides: [], effectivePrice: 250, offered: true, effectiveSoldOut: false };
  const routes = () => ({ "GET /api/menu": () => [item], "GET /api/menu/categories": () => [{ id: "c1", name: "Starters", sortOrder: 1, active: true }], "GET /api/menu/modifier-groups": () => [] });

  it("the Manager sets this outlet's price and sold-out, but cannot edit the item, its base price or tax", async () => {
    state.routes = routes();
    renderAsRole(<MenuItemDetail id="m1" />, "MANAGER_MULTI_OUTLET");
    await screen.findByRole("heading", { name: /Paneer Tikka/ });
    expect(screen.getByRole("button", { name: "Set price" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sold out here" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Edit/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Sold out \(all outlets\)/ })).toBeNull();
  });

  it("a cashier changes nothing; the Owner gets the organization menu actions", async () => {
    state.routes = routes();
    const c = renderAsRole(<MenuItemDetail id="m1" />, "CASHIER");
    await screen.findByRole("heading", { name: /Paneer Tikka/ });
    expect(screen.queryByRole("button", { name: "Set price" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Sold out here" })).toBeNull();
    c.unmount();
    renderAsRole(<MenuItemDetail id="m1" />, "OWNER");
    await screen.findByRole("heading", { name: /Paneer Tikka/ });
    expect(screen.getByRole("button", { name: /^Edit/ })).toBeInTheDocument();
  });
});

describe("recipes: drafts for the Manager, approval for the Owner", () => {
  const line = { id: "l1", componentType: "MATERIAL", materialId: "mat1", subRecipeId: null, qty: "150", unitId: "g", wastagePct: "0", sortOrder: 0, name: "Paneer", sku: "RM-1", unit: "g" };
  const draft = { id: "v2", version: 2, status: "DRAFT", effectiveFrom: at, yieldQty: "1", yieldUnitId: null, yieldUnit: null, servingSize: "1", notes: null, approvedAt: null, createdAt: at, lines: [line] };
  // A sub-recipe (the batch-production switch exists only for sub-recipes).
  const recipe = { id: "r1", name: "Paneer Tikka", outputType: "SUB_RECIPE", active: true, menuItemId: null, outputMaterialId: "mat9", createdAt: at, stocked: false, menuItem: null, outputMaterial: { id: "mat9", name: "Tikka base", sku: "SF-1" }, versions: [draft] };
  const routes = () => ({ "GET /api/recipes/r1": () => recipe, "GET /api/master/units": () => [], "GET /api/master/materials": () => ({ items: [], nextCursor: null }) });

  it("the one-outlet Manager edits and discards the draft, sees it awaits the Owner, and cannot approve or switch batches", async () => {
    state.routes = { ...routes(), "POST /api/recipes/versions/v2/archive": () => ({}) };
    renderAsRole(<RecipeDetail id="r1" />, "MANAGER_ONE_OUTLET");
    await screen.findByRole("heading", { name: "Paneer Tikka" });
    expect(screen.getByText("Draft — awaiting Owner approval")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Edit draft/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Make in batches|Make to order/ })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Discard draft" }));
    await userEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]).toMatchObject({ path: "/api/recipes/versions/v2/archive" });
  });

  it("the Owner approves and switches batch production; an Admin cannot", async () => {
    state.routes = routes();
    const a = renderAsRole(<RecipeDetail id="r1" />, "ADMIN");
    await screen.findByRole("heading", { name: "Paneer Tikka" });
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Make in batches/ })).toBeNull();
    a.unmount();
    renderAsRole(<RecipeDetail id="r1" />, "OWNER");
    await screen.findByRole("heading", { name: "Paneer Tikka" });
    expect(screen.getByRole("button", { name: "Approve" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Make in batches/ })).toBeInTheDocument();
    expect(screen.queryByText("Draft — awaiting Owner approval")).toBeNull();
  });

  it("creating recipes follows the shared-catalogue rule: the one-outlet Manager yes, a Manager of one outlet among several no", async () => {
    state.routes = { "GET /api/recipes": () => [] };
    const one = renderAsRole(<RecipesScreen />, "MANAGER_ONE_OUTLET");
    expect(await screen.findByRole("button", { name: /New recipe/ })).toBeInTheDocument();
    one.unmount();
    renderAsRole(<RecipesScreen />, "MANAGER_MULTI_OUTLET");
    await waitFor(() => expect(gets("/api/recipes").length).toBeGreaterThan(1));
    expect(screen.queryByRole("button", { name: /New recipe/ })).toBeNull();
  });
});

describe("suppliers: approval and payment details are the Owner's", () => {
  const vendor = (over = {}) => ({ id: "v1", name: "Fresh Dairy", companyName: null, phone: "9000", email: null, gstin: "27ABCDE1234F1Z5", active: false, status: "BLACKLISTED", statusReason: "Short weight", paymentTerms: "NET15", creditLimit: "0", address: null, bankAccount: "••••", bankIfsc: "••••", upiId: "••••", paymentDetailsRestricted: true, notes: null, materials: [], contacts: [], ...over });

  it("the Manager can blacklist but not lift a blacklist; the Owner can", async () => {
    state.routes = { "GET /api/master/vendors/v1": () => vendor() };
    const m = renderAsRole(<VendorDetail id="v1" />, "MANAGER_ONE_OUTLET");
    expect(await screen.findByText(/restricted to the Owner/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Lift blacklist" })).toBeNull();
    m.unmount();
    state.routes = { "GET /api/master/vendors/v1": () => vendor({ bankAccount: "123412341234", paymentDetailsRestricted: false }) };
    renderAsRole(<VendorDetail id="v1" />, "OWNER");
    expect(await screen.findByRole("button", { name: "Lift blacklist" })).toBeInTheDocument();
    expect(screen.getByText("123412341234")).toBeInTheDocument();
  });

  it("a Manager of one outlet among several gets no supplier edits (shared catalogue)", async () => {
    state.routes = { "GET /api/master/vendors/v1": () => vendor({ status: "ACTIVE", active: true }) };
    renderAsRole(<VendorDetail id="v1" />, "MANAGER_MULTI_OUTLET");
    await screen.findByRole("heading", { name: "Fresh Dairy" });
    expect(screen.queryByRole("button", { name: /Edit|Deactivate|Blacklist|Link material/ })).toBeNull();
  });
});

describe("customers: one-guest lookup for staff, the list for the Owner", () => {
  it("the Manager looks up by the full phone number only, and the list is never requested", async () => {
    state.routes = { "GET /api/customers": (c) => (c.query.get("phone") === "9876543210" ? [{ id: "c1", name: "Meera", phone: "9876543210", email: null, birthday: null, notes: null, createdAt: at }] : []) };
    renderAsRole(<CustomersScreen />, "MANAGER_ONE_OUTLET");
    expect(await screen.findByRole("heading", { name: "Customer lookup" })).toBeInTheDocument();
    expect(gets("/api/customers")).toHaveLength(0);
    await userEvent.type(screen.getByLabelText("Phone number"), "98765");
    await userEvent.click(screen.getByRole("button", { name: "Look up" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("full phone number");
    expect(gets("/api/customers")).toHaveLength(0); // a partial number is never sent
    await userEvent.type(screen.getByLabelText("Phone number"), "43210");
    await userEvent.click(screen.getByRole("button", { name: "Look up" }));
    expect(await screen.findByText("Meera")).toBeInTheDocument();
    expect([...gets("/api/customers")[0].query.keys()]).toEqual(["phone"]); // no search, no paging
  });

  it("the Owner gets the list with search", async () => {
    state.routes = { "GET /api/customers": () => [{ id: "c1", name: "Meera", phone: "9876543210", email: null, birthday: null, notes: null, createdAt: at }] };
    renderAsRole(<CustomersScreen />, "OWNER");
    expect(await screen.findByRole("table", { name: "Customers" })).toBeInTheDocument();
    expect(screen.getByRole("searchbox")).toBeInTheDocument();
  });

  it("the referral list (guest names) is the Owner's; the Manager sees why, and it is never requested", async () => {
    state.routes = { "GET /api/growth/tiers": () => [], "GET /api/growth/referrals/summary": () => ({ pending: 0, rewarded: 0, rejected: 0, pointsGiven: 0 }), "GET /api/growth/settings": () => ({ referralEnabled: true, referrerPoints: 100, refereePoints: 50, referralMinOrderValue: 200, referralMonthlyCap: 20 }) };
    renderAsRole(<LoyaltyScreen />, "MANAGER_ONE_OUTLET");
    await userEvent.click(await screen.findByRole("tab", { name: "Referrals" }));
    expect(await screen.findByTestId("referral-list-restricted")).toHaveTextContent("Owner only");
    expect(gets("/api/growth/referrals")).toHaveLength(0);
  });
});

describe("outlet settings: the Manager saves ordinary details without touching structural ones", () => {
  const outlet = { id: OUT_A, code: "A1", name: "Andheri", address: null, gstin: "27ABCDE1234F1Z5", phone: "9000", currency: "INR", timezone: "Asia/Kolkata", openTime: null, closeTime: null, active: true };

  it("a phone change sends only the phone (not the outlet's GSTIN); GSTIN, code and timezone are read-only; no deactivation", async () => {
    state.routes = { "GET /api/master/outlets": () => [outlet], "PATCH /api/master/outlets/out-a": () => ({}) };
    renderAsRole(<OutletsScreen />, "MANAGER_ONE_OUTLET");
    expect(screen.queryByRole("button", { name: /New outlet/ })).toBeNull();
    await userEvent.click(await screen.findByRole("button", { name: "Edit" }));
    expect(screen.queryByRole("button", { name: /Deactivate/ })).toBeNull();
    const d = await screen.findByRole("dialog");
    expect(within(d).getByLabelText(/^GSTIN/)).toBeDisabled();
    expect(within(d).getByLabelText(/^Code/)).toBeDisabled();
    expect(within(d).getByLabelText(/^Timezone/)).toBeDisabled();
    setValue(within(d).getByLabelText(/^Phone/), "9111");
    await userEvent.click(within(d).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0].body).toEqual({ phone: "9111" });
  });

  it("the Owner changes the GSTIN, and only what changed is sent", async () => {
    state.routes = { "GET /api/master/outlets": () => [outlet], "PATCH /api/master/outlets/out-a": () => ({}) };
    renderAsRole(<OutletsScreen />, "OWNER");
    expect(await screen.findByRole("button", { name: /New outlet/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Deactivate" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Edit" }));
    const d = await screen.findByRole("dialog");
    setValue(within(d).getByLabelText(/^GSTIN/), "27AAPFU0939F1ZV");
    await userEvent.click(within(d).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0].body).toEqual({ gstin: "27AAPFU0939F1ZV" });
  });
});
