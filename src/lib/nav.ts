/**
 * Operator navigation. Each entry names the permission(s) the backend enforces
 * for that surface's primary read; the shell only lists entries the user holds
 * at the selected outlet (`anyOf`: at least one). This is a convenience — every
 * API still authorizes on its own. Entries marked `planned` describe surfaces
 * whose screens are not built yet; they are never shown (no links to 404s).
 */
import type { Permission } from "@/server/auth/rbac";
import type { IconName } from "@/components/ui/Icon";
import type { Feature } from "@/lib/edition";

/** Sections by job (UX fix list 2026-11-25): what people come to do, not how the system is built. */
export type NavSection = "Operations" | "Menu" | "Stock" | "Buying" | "Guests & marketing" | "People" | "Money" | "Insights" | "Setup";

export type NavItem = {
  href: string;
  label: string;
  icon: IconName;
  /** Required permission (single). */
  permission?: Permission;
  /** Alternative: any one of these permissions. */
  anyOf?: Permission[];
  section?: NavSection;
  description: string;
  /** Screen not built yet: kept for the route map, hidden from navigation. */
  planned?: true;
  /** Deferred-feature screen (lib/edition.ts): hidden, and its page 404s, in an edition that does not serve it. */
  feature?: Feature;
  /**
   * A settings page: listed on the Settings page (/settings), not in the side menu (UX fix list 2026-11-25). Still at its
   * own address, still found by Ctrl+K, still gated by its own permission.
   */
  hub?: { group: SettingsGroup };
  /** A rarely used tool: folded under "More tools" at the bottom of the side menu. Still found by Ctrl+K. */
  more?: true;
};

export const SETTINGS_GROUPS = ["Restaurant", "Devices & printing", "People & access", "Buying & money rules", "Connections", "Data & safety"] as const;
export type SettingsGroup = (typeof SETTINGS_GROUPS)[number];

/** Every permission a report in the report center needs (tests/ui/stage-a5-screens.test.tsx keeps it equal to services/reports.ts). */
export const REPORT_NAV_PERMISSIONS: readonly Permission[] = ["reports.view", "finance.view", "inventory.view", "purchase.view", "staff.schedule", "audit.view", "customer.export"];

export const NAV_ITEMS: NavItem[] = [
  { href: "/dashboard", label: "Dashboard", icon: "home", section: "Operations", description: "Today at this outlet" },
  { href: "/pos", label: "POS", icon: "pos", permission: "order.create", section: "Operations", description: "Take orders and payments" },
  { href: "/captain", label: "Captain (mobile)", icon: "table", permission: "order.create", section: "Operations", description: "Tables, orders and kitchen status on a phone", feature: "mobileApps" },
  { href: "/manager", label: "Manager (mobile)", icon: "chart", anyOf: ["reports.view", "finance.view"], section: "Operations", description: "Today, live operations, alerts and staff on a phone", feature: "mobileApps" },
  { href: "/kitchen", label: "Kitchen", icon: "kitchen", permission: "kot.view", section: "Operations", description: "Kitchen display (KDS)" },
  { href: "/reservations", label: "Reservations", icon: "calendar", permission: "reservation.manage", section: "Operations", description: "Bookings and waitlist" },
  { href: "/tables", label: "Floors & tables", icon: "table", anyOf: ["outlet.manage", "order.view", "reservation.manage"], section: "Operations", description: "Floor plan, table status, QR" },

  { href: "/menu", label: "Menu items", icon: "menuBook", permission: "menu.view", section: "Menu", description: "Items, variants, outlet price and availability" },
  { href: "/menu/categories", label: "Categories", icon: "tag", permission: "menu.view", section: "Menu", description: "Menu categories" },
  { href: "/menu/modifiers", label: "Modifiers", icon: "sliders", permission: "menu.view", section: "Menu", description: "Modifier groups and options" },
  { href: "/recipes", label: "Recipes", icon: "flask", permission: "recipe.view", section: "Menu", description: "Recipes, versions and costing" },

  { href: "/inventory", label: "Stock", icon: "box", permission: "inventory.view", section: "Stock", description: "Stock on hand from the ledger" },
  { href: "/inventory/matrix", label: "Stock matrix", icon: "grid", permission: "inventory.view", section: "Stock", description: "Every material against every department" , more: true },
  { href: "/inventory/ledger", label: "Ledger", icon: "list", permission: "inventory.view", section: "Stock", description: "Append-only stock ledger" , more: true },
  { href: "/inventory/transfers", label: "Transfers", icon: "swap", permission: "inventory.view", section: "Stock", description: "Inter-outlet transfers" , more: true },
  { href: "/inventory/issues", label: "Issues", icon: "send", permission: "inventory.view", section: "Stock", description: "Stock issues to departments" , more: true },
  { href: "/inventory/counts", label: "Stock counts", icon: "clipboard", permission: "inventory.view", section: "Stock", description: "Physical counts and variance" },
  { href: "/inventory/wastage", label: "Wastage", icon: "trash", permission: "inventory.view", section: "Stock", description: "Wastage documents" },
  { href: "/inventory/worksheet", label: "Dish production", icon: "kitchen", permission: "inventory.view", section: "Stock", description: "Prepared, sold and wasted per dish per day" , more: true },
  { href: "/inventory/production", label: "Production", icon: "factory", permission: "inventory.view", section: "Stock", description: "Sub-recipe batches" , more: true },
  { href: "/inventory/expiry", label: "Expiry", icon: "clock", permission: "inventory.view", section: "Stock", description: "Batches that expire soon: the earliest to use first, with batch and FSSAI lot" },
  { href: "/inventory/variance", label: "Variance", icon: "scale", permission: "reports.view", section: "Stock", description: "Expected vs actual usage, and food cost leakage" },
  { href: "/inventory/labels", label: "Stock labels", icon: "qr", permission: "inventory.view", section: "Stock", description: "Print QR shelf labels and scan them to see stock" , more: true },

  { href: "/procurement/reorder", label: "Reorder", icon: "refresh", permission: "purchase.view", section: "Buying", description: "What to buy: items below their reorder point" },
  { href: "/inventory/forecast", label: "Demand forecast", icon: "chart", permission: "inventory.view", section: "Buying", description: "Estimated usage for the next days, with how sure it is and why; never orders by itself" , more: true },
  { href: "/procurement/queue", label: "Procurement queue", icon: "inbox", anyOf: ["purchase.view", "indent.create"], section: "Buying", description: "Purchase orders and indents in one list, with what needs approval first" , more: true },
  { href: "/procurement/rfqs", label: "Quotations (RFQ)", icon: "clipboard", permission: "purchase.view", section: "Buying", description: "Ask approved suppliers for prices, compare landed cost, award per item, raise POs" , more: true },
  { href: "/procurement/prices", label: "Supplier prices", icon: "tag", permission: "purchase.view", section: "Buying", description: "Every vendor's price per base unit, and purchase price history" },
  { href: "/procurement/indents", label: "Indents", icon: "note", anyOf: ["purchase.view", "indent.create"], section: "Buying", description: "Purchase requests and kitchen indents" , more: true },
  { href: "/procurement/purchase-orders", label: "Purchase orders", icon: "cart", permission: "purchase.view", section: "Buying", description: "Orders to vendors" },
  { href: "/procurement/grns", label: "Goods receipts", icon: "inbox", permission: "purchase.view", section: "Buying", description: "GRNs (post to the ledger)" },
  { href: "/procurement/bills", label: "Purchase bills", icon: "receipt", permission: "purchase.view", section: "Buying", description: "Vendor bills" },
  { href: "/procurement/payments", label: "Vendor payments", icon: "cash", permission: "finance.view", section: "Buying", description: "Payments and vendor dues" },

  { href: "/master/materials", label: "Materials", icon: "leaf", permission: "master.view", section: "Stock", description: "Raw materials and categories" },
  { href: "/master/vendors", label: "Vendors", icon: "truck", permission: "vendor.view", section: "Buying", description: "Vendors and supplied materials" },
  { href: "/master/units", label: "Units", icon: "ruler", permission: "master.view", section: "Stock", more: true, description: "Units and conversions" },

  // Stage A5 (D4): the page is a one-guest lookup for customer.view and the full list for the Owner (customer.export);
  // segments list the whole customer base, so they are the Owner's.
  { href: "/customers", label: "Customers", icon: "users", permission: "customer.view", section: "Guests & marketing", description: "Look up a guest; the full list for the Owner" },
  { href: "/customers/segments", label: "Segments", icon: "chart", permission: "customer.export", section: "Guests & marketing", description: "Rule-based guest segments" , more: true },
  { href: "/customers/feedback", label: "Feedback", icon: "star", permission: "customer.view", section: "Guests & marketing", description: "What guests say, who followed up, what keeps going wrong", feature: "growth" },
  { href: "/customers/loyalty", label: "Loyalty & referrals", icon: "wallet", permission: "customer.view", section: "Guests & marketing", description: "Tiers from 365-day spend, and referral rewards", feature: "growth" },
  { href: "/customers/coupons", label: "Coupons", icon: "tag", permission: "growth.view", section: "Guests & marketing", description: "Codes for guests and the counter, priced by the server", feature: "growth" },
  { href: "/customers/campaigns", label: "Campaigns", icon: "send", permission: "growth.view", section: "Guests & marketing", description: "Offers to guests who agreed to hear from you", feature: "growth" },
  { href: "/customers/growth-settings", label: "Growth settings", icon: "sliders", permission: "growth.view", section: "Guests & marketing", description: "Automatic offers, quiet hours, feedback and the morning summary", feature: "growth" },

  { href: "/staff", label: "Staff", icon: "user", permission: "staff.manage", section: "People", description: "Users, roles and outlet access" },
  { href: "/staff/roster", label: "Roster", icon: "calendar", section: "People", description: "Who works which shift, and my shifts" },
  { href: "/staff/attendance", label: "Attendance", icon: "clock", section: "People", description: "Check-in / check-out" },
  { href: "/staff/leave", label: "Leave", icon: "calendar", section: "People", description: "Leave requests" },
  { href: "/staff/tasks", label: "Tasks", icon: "check", permission: "task.view", section: "People", description: "Tasks and follow-ups" },
  { href: "/staff/checklists", label: "Checklists", icon: "list", permission: "task.view", section: "People", description: "Opening, closing and training duty lists" },

  { href: "/finance/money-desk", label: "Money desk", icon: "scale", permission: "finance.view", section: "Money", description: "Close the day: POS vs declared vs bank, deposits, discrepancies" },
  { href: "/finance/aggregators", label: "Aggregators", icon: "truck", permission: "finance.view", section: "Money", description: "Zomato and Swiggy payouts against orders, charges and net margin", feature: "aggregators" },
  { href: "/finance", label: "Finance overview", icon: "chart", permission: "finance.view", section: "Money", description: "Daily closing and P&L" },
  { href: "/finance/payments", label: "Payments & refunds", icon: "card", permission: "finance.view", section: "Money", description: "Customer payments and refunds" },
  { href: "/finance/expenses", label: "Expenses", icon: "receipt", permission: "finance.view", section: "Money", description: "Outlet expenses" },
  { href: "/finance/petty-cash", label: "Petty cash", icon: "wallet", anyOf: ["finance.view", "finance.petty_cash"], section: "Money", description: "Petty cash box" },
  { href: "/finance/drawer", label: "Cash drawer", icon: "cash", anyOf: ["finance.view", "payment.take"], section: "Money", description: "Drawer sessions" },
  { href: "/finance/reconciliation", label: "Reconciliation", icon: "scale", permission: "finance.view", section: "Money", description: "Daily and provider reconciliation" , more: true },

  { href: "/analytics", label: "Analytics", icon: "chart", anyOf: ["reports.view", "finance.view", "inventory.view", "purchase.view"], section: "Insights", description: "Sales, menu, stock and finance analytics with rule-based insights" },
  { href: "/reports/discounts", label: "Discounts", icon: "receipt", permission: "reports.view", section: "Insights", description: "Discounts, staff meals and complimentary items, by reason and by person" },
  { href: "/analytics/menu-engineering", label: "Menu engineering", icon: "star", permission: "reports.view", anyOf: ["recipe.view"] /* the service also needs recipe.view */, section: "Insights", description: "Stars, plow-horses, puzzles and dogs from real sales and costs" },
  { href: "/analytics/prep-times", label: "Dish prep times", icon: "clock", permission: "kot.view", section: "Insights", description: "How long dishes really take, measured from the KDS" },
  { href: "/analytics/departments", label: "Department costing", icon: "factory", permission: "reports.view", section: "Insights", description: "Department P&L and daily costing" , more: true },
  // Shown only to holders of a permission some report needs (REPORT_NAV_PERMISSIONS), so it never opens empty.
  { href: "/reports", label: "Reports", icon: "chart", anyOf: [...REPORT_NAV_PERMISSIONS], section: "Insights", description: "Report center" },
  { href: "/exports", label: "Exports", icon: "download", permission: "export.run", section: "Insights", description: "Background CSV exports" , more: true },
  { href: "/anomalies", label: "Anomalies", icon: "alert", permission: "anomaly.view", section: "Insights", description: "Detected operational anomalies" , more: true },
  { href: "/notifications", label: "Notifications", icon: "bell", section: "Insights", description: "Your notifications" },

  { href: "/settings", label: "Settings", icon: "sliders", section: "Setup", description: "Restaurant, devices and printing, people and access, connections, backups" },
  { href: "/setup", label: "Restaurant setup", icon: "sliders", permission: "org.manage", section: "Setup", description: "Onboarding: menu, recipe drafts and approval, opening stock, completion" },
  { href: "/settings/organization", label: "Organization", icon: "building", anyOf: ["org.manage", "outlet.manage"], section: "Setup", description: "Organization profile" , hub: { group: "Restaurant" } },
  { href: "/settings/outlets", label: "Outlets", icon: "store", anyOf: ["org.manage", "outlet.manage"], section: "Setup", description: "Outlets" , hub: { group: "Restaurant" } },
  { href: "/settings/roles", label: "Roles & permissions", icon: "shield", permission: "org.manage", section: "Setup", description: "Choose what each staff role can do in your restaurant" , hub: { group: "People & access" } },
  { href: "/settings/purchasing", label: "Purchasing rules", icon: "sliders", permission: "org.manage", section: "Setup", description: "Who approves a purchase order, by its size: automatic below one amount, two approvers above another" , hub: { group: "Buying & money rules" } },
  { href: "/settings/integrations", label: "Integrations", icon: "swap", permission: "integration.manage", section: "Setup", description: "Payment gateway, ordering platforms, messaging, accounting export" , hub: { group: "Connections" } },
  { href: "/settings/cloud-sync", label: "Cloud sync", icon: "swap", permission: "outlet.manage", section: "Setup", description: "Link the desktop POS to the hosted restaurant, or pair a desktop from the hosted POS", feature: "cloudSync" , hub: { group: "Devices & printing" } },
  { href: "/settings/support", label: "Help & support", icon: "shield", permission: "outlet.manage", section: "Setup", description: "What to check first when something does not work, and the support report to send us" , hub: { group: "Data & safety" } },
  { href: "/settings/backups", label: "Backups", icon: "shield", permission: "outlet.manage", section: "Setup", description: "Last backup, next backup, the backup drive and what to do when one fails" , hub: { group: "Data & safety" } },
  { href: "/settings/receipts", label: "Receipt templates", icon: "receipt", permission: "settings.receipts", section: "Setup", description: "What bills and receipts show on 58 mm, 80 mm and A4" , hub: { group: "Devices & printing" } },
  { href: "/settings/printers", label: "Printers & drawer", icon: "receipt", anyOf: ["outlet.manage", "payment.take"], section: "Setup", description: "Receipt / kitchen printers and the cash drawer" , hub: { group: "Devices & printing" } },
  { href: "/settings/closures", label: "Operating calendar", icon: "calendar", anyOf: ["outlet.manage", "dashboard.owner"], section: "Setup", description: "Planned closures the owner view leaves out of comparisons" , hub: { group: "Restaurant" } },
  { href: "/settings/sales-targets", label: "Sales targets", icon: "chart", permission: "dashboard.owner", section: "Setup", description: "Daily net-sales targets shown on the owner view" , hub: { group: "Restaurant" } },
  { href: "/settings/terminals", label: "Terminals", icon: "shield", permission: "outlet.manage", section: "Setup", description: "Tills where staff take over with their PIN; revoke a lost device" , hub: { group: "Devices & printing" } },
  { href: "/settings/departments", label: "Departments", icon: "grid", permission: "master.view", section: "Setup", description: "Outlet departments" , hub: { group: "Restaurant" } },
  { href: "/audit", label: "Audit log", icon: "shield", permission: "audit.view", section: "Setup", description: "Who changed what" , hub: { group: "Data & safety" } },
];

export function navAllowed(item: Pick<NavItem, "permission" | "anyOf">, permissions: ReadonlySet<string>): boolean {
  if (item.permission && !permissions.has(item.permission)) return false;
  if (item.anyOf && !item.anyOf.some((p) => permissions.has(p))) return false;
  return true;
}

/** `served`: the edition's features (server/config/edition.ts); entries of any other feature are left out. */
export function visibleNav(permissions: ReadonlySet<string>, items: NavItem[] = NAV_ITEMS, served?: ReadonlySet<Feature>): NavItem[] {
  const shown = items.filter((i) => !i.planned && (!i.feature || !served || served.has(i.feature)) && navAllowed(i, permissions));
  // The Settings page only for someone who can open at least one settings page.
  return shown.some((i) => i.hub) ? shown : shown.filter((i) => i.href !== "/settings");
}

/** What the side menu lists directly, and what it folds under "More tools" (settings pages live on /settings). */
export function sideNavParts(items: NavItem[]): { main: NavItem[]; more: NavItem[] } {
  const listed = items.filter((i) => !i.hub);
  return { main: listed.filter((i) => !i.more), more: listed.filter((i) => i.more) };
}

/** Visible items grouped by section, in declaration order. */
/** Outlets without a kitchen display screen (Outlet.kdsEnabled false) hide the Kitchen display link. */
export function withKitchenDisplay(items: NavItem[], kdsEnabled: boolean): NavItem[] {
  return kdsEnabled ? items : items.filter((i) => i.href !== "/kitchen");
}

export function groupNav(items: NavItem[]): Array<{ section: NavSection | null; items: NavItem[] }> {
  const groups: Array<{ section: NavSection | null; items: NavItem[] }> = [];
  for (const item of items) {
    const section = item.section ?? null;
    const g = groups.find((x) => x.section === section);
    if (g) g.items.push(item);
    else groups.push({ section, items: [item] });
  }
  return groups;
}

/** The nav entry that owns `pathname` (longest matching href). */
export function navFor(pathname: string, items: NavItem[] = NAV_ITEMS): NavItem | undefined {
  return items.filter((i) => pathname === i.href || pathname.startsWith(`${i.href}/`)).sort((a, b) => b.href.length - a.href.length)[0];
}

/** The side-menu entry to highlight: a settings page highlights "Settings". */
export function sideNavCurrent(pathname: string, items: NavItem[]): string | undefined {
  const owner = navFor(pathname, items);
  return owner?.hub ? "/settings" : owner?.href;
}

// ------------------------------------------------------------ sections (UI phase 1, 2026-12-02)

/**
 * The icon rail: one entry per section, each opening its own landing page of tiles (/hub/<slug>), with the
 * section's pages as tabs above every page inside it. Home is the dashboard; Setup is the Settings page.
 */
export type SectionMeta = { section: NavSection; slug: string; label: string; icon: IconName; description: string };
export const SECTIONS: SectionMeta[] = [
  { section: "Operations", slug: "service", label: "Service", icon: "pos", description: "Take orders, run the floor and the kitchen" },
  { section: "Menu", slug: "menu", label: "Menu", icon: "menuBook", description: "Dishes, categories, add-ons and recipes" },
  { section: "Stock", slug: "stock", label: "Stock", icon: "box", description: "What is on the shelf, counts, wastage and production" },
  { section: "Buying", slug: "buying", label: "Buying", icon: "cart", description: "From what to buy to paying the vendor" },
  { section: "Guests & marketing", slug: "guests", label: "Guests", icon: "users", description: "Customers, feedback, loyalty, coupons and campaigns" },
  { section: "People", slug: "people", label: "People", icon: "user", description: "Team, shifts, attendance, leave and tasks" },
  { section: "Money", slug: "money", label: "Money", icon: "wallet", description: "Close the day, payments, expenses and cash" },
  { section: "Insights", slug: "insights", label: "Insights", icon: "chart", description: "Reports, analytics and alerts" },
  { section: "Setup", slug: "settings", label: "Settings", icon: "sliders", description: "Restaurant, devices, people and access" },
];
export const sectionBySlug = (slug: string) => SECTIONS.find((s) => s.slug === slug);

/** Where a rail entry goes: Settings to its own page, every other section to its landing page. */
export const sectionHref = (s: SectionMeta) => (s.section === "Setup" ? "/settings" : `/hub/${s.slug}`);

/** The section a path belongs to (a settings page belongs to Setup), or null (the dashboard, unknown pages). */
export function sectionOf(pathname: string, items: NavItem[]): NavSection | null {
  if (pathname.startsWith("/hub/")) return sectionBySlug(pathname.slice(5).split("/")[0])?.section ?? null;
  const owner = navFor(pathname, items);
  if (!owner || owner.href === "/dashboard") return null;
  return owner.hub ? "Setup" : owner.section ?? null;
}

/** The pages of a section the user can open, as listed on its landing page and in its tabs (settings pages excluded). */
export function sectionItems(section: NavSection, items: NavItem[]): NavItem[] {
  return items.filter((i) => i.section === section && !i.hub && i.href !== "/dashboard");
}

/** Rail entries for the sections the user has at least one page in. */
export function railSections(items: NavItem[]): SectionMeta[] {
  return SECTIONS.filter((s) => (s.section === "Setup" ? items.some((i) => i.href === "/settings") : sectionItems(s.section, items).length > 0));
}
