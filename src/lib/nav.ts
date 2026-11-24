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

export type NavSection = "Operations" | "Menu" | "Inventory" | "Purchasing" | "Master data" | "Customers" | "People" | "Finance" | "Insights" | "Admin";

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
};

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

  { href: "/inventory", label: "Stock", icon: "box", permission: "inventory.view", section: "Inventory", description: "Stock on hand from the ledger" },
  { href: "/inventory/matrix", label: "Stock matrix", icon: "grid", permission: "inventory.view", section: "Inventory", description: "Every material against every department" },
  { href: "/inventory/ledger", label: "Ledger", icon: "list", permission: "inventory.view", section: "Inventory", description: "Append-only stock ledger" },
  { href: "/inventory/transfers", label: "Transfers", icon: "swap", permission: "inventory.view", section: "Inventory", description: "Inter-outlet transfers" },
  { href: "/inventory/issues", label: "Issues", icon: "send", permission: "inventory.view", section: "Inventory", description: "Stock issues to departments" },
  { href: "/inventory/counts", label: "Stock counts", icon: "clipboard", permission: "inventory.view", section: "Inventory", description: "Physical counts and variance" },
  { href: "/inventory/wastage", label: "Wastage", icon: "trash", permission: "inventory.view", section: "Inventory", description: "Wastage documents" },
  { href: "/inventory/worksheet", label: "Dish production", icon: "kitchen", permission: "inventory.view", section: "Inventory", description: "Prepared, sold and wasted per dish per day" },
  { href: "/inventory/production", label: "Production", icon: "factory", permission: "inventory.view", section: "Inventory", description: "Sub-recipe batches" },
  { href: "/inventory/expiry", label: "Expiry", icon: "clock", permission: "inventory.view", section: "Inventory", description: "Batches that expire soon: the earliest to use first, with batch and FSSAI lot" },
  { href: "/inventory/variance", label: "Variance", icon: "scale", permission: "reports.view", section: "Inventory", description: "Expected vs actual usage, and food cost leakage" },
  { href: "/inventory/labels", label: "Stock labels", icon: "qr", permission: "inventory.view", section: "Inventory", description: "Print QR shelf labels and scan them to see stock" },

  { href: "/procurement/reorder", label: "Reorder", icon: "refresh", permission: "purchase.view", section: "Purchasing", description: "What to buy: items below their reorder point" },
  { href: "/inventory/forecast", label: "Demand forecast", icon: "chart", permission: "inventory.view", section: "Purchasing", description: "Estimated usage for the next days, with how sure it is and why; never orders by itself" },
  { href: "/procurement/queue", label: "Procurement queue", icon: "inbox", anyOf: ["purchase.view", "indent.create"], section: "Purchasing", description: "Purchase orders and indents in one list, with what needs approval first" },
  { href: "/procurement/rfqs", label: "Quotations (RFQ)", icon: "clipboard", permission: "purchase.view", section: "Purchasing", description: "Ask approved suppliers for prices, compare landed cost, award per item, raise POs" },
  { href: "/procurement/prices", label: "Supplier prices", icon: "tag", permission: "purchase.view", section: "Purchasing", description: "Every vendor's price per base unit, and purchase price history" },
  { href: "/procurement/indents", label: "Indents", icon: "note", anyOf: ["purchase.view", "indent.create"], section: "Purchasing", description: "Purchase requests and kitchen indents" },
  { href: "/procurement/purchase-orders", label: "Purchase orders", icon: "cart", permission: "purchase.view", section: "Purchasing", description: "Orders to vendors" },
  { href: "/procurement/grns", label: "Goods receipts", icon: "inbox", permission: "purchase.view", section: "Purchasing", description: "GRNs (post to the ledger)" },
  { href: "/procurement/bills", label: "Purchase bills", icon: "receipt", permission: "purchase.view", section: "Purchasing", description: "Vendor bills" },
  { href: "/procurement/payments", label: "Vendor payments", icon: "cash", permission: "finance.view", section: "Purchasing", description: "Payments and vendor dues" },

  { href: "/master/materials", label: "Materials", icon: "leaf", permission: "master.view", section: "Master data", description: "Raw materials and categories" },
  { href: "/master/vendors", label: "Vendors", icon: "truck", permission: "vendor.view", section: "Master data", description: "Vendors and supplied materials" },
  { href: "/master/units", label: "Units", icon: "ruler", permission: "master.view", section: "Master data", description: "Units and conversions" },

  // Stage A5 (D4): the page is a one-guest lookup for customer.view and the full list for the Owner (customer.export);
  // segments list the whole customer base, so they are the Owner's.
  { href: "/customers", label: "Customers", icon: "users", permission: "customer.view", section: "Customers", description: "Look up a guest; the full list for the Owner" },
  { href: "/customers/segments", label: "Segments", icon: "chart", permission: "customer.export", section: "Customers", description: "Rule-based guest segments" },
  { href: "/customers/feedback", label: "Feedback", icon: "star", permission: "customer.view", section: "Customers", description: "What guests say, who followed up, what keeps going wrong", feature: "growth" },
  { href: "/customers/loyalty", label: "Loyalty & referrals", icon: "wallet", permission: "customer.view", section: "Customers", description: "Tiers from 365-day spend, and referral rewards", feature: "growth" },
  { href: "/customers/coupons", label: "Coupons", icon: "tag", permission: "growth.view", section: "Customers", description: "Codes for guests and the counter, priced by the server", feature: "growth" },
  { href: "/customers/campaigns", label: "Campaigns", icon: "send", permission: "growth.view", section: "Customers", description: "Offers to guests who agreed to hear from you", feature: "growth" },
  { href: "/customers/growth-settings", label: "Growth settings", icon: "sliders", permission: "growth.view", section: "Customers", description: "Automatic offers, quiet hours, feedback and the morning summary", feature: "growth" },

  { href: "/staff", label: "Staff", icon: "user", permission: "staff.manage", section: "People", description: "Users, roles and outlet access" },
  { href: "/staff/roster", label: "Roster", icon: "calendar", section: "People", description: "Who works which shift, and my shifts" },
  { href: "/staff/attendance", label: "Attendance", icon: "clock", section: "People", description: "Check-in / check-out" },
  { href: "/staff/leave", label: "Leave", icon: "calendar", section: "People", description: "Leave requests" },
  { href: "/staff/tasks", label: "Tasks", icon: "check", permission: "task.view", section: "People", description: "Tasks and follow-ups" },
  { href: "/staff/checklists", label: "Checklists", icon: "list", permission: "task.view", section: "People", description: "Opening, closing and training duty lists" },

  { href: "/finance/money-desk", label: "Money desk", icon: "scale", permission: "finance.view", section: "Finance", description: "Close the day: POS vs declared vs bank, deposits, discrepancies" },
  { href: "/finance/aggregators", label: "Aggregators", icon: "truck", permission: "finance.view", section: "Finance", description: "Zomato and Swiggy payouts against orders, charges and net margin", feature: "aggregators" },
  { href: "/finance", label: "Finance overview", icon: "chart", permission: "finance.view", section: "Finance", description: "Daily closing and P&L" },
  { href: "/finance/payments", label: "Payments & refunds", icon: "card", permission: "finance.view", section: "Finance", description: "Customer payments and refunds" },
  { href: "/finance/expenses", label: "Expenses", icon: "receipt", permission: "finance.view", section: "Finance", description: "Outlet expenses" },
  { href: "/finance/petty-cash", label: "Petty cash", icon: "wallet", anyOf: ["finance.view", "finance.petty_cash"], section: "Finance", description: "Petty cash box" },
  { href: "/finance/drawer", label: "Cash drawer", icon: "cash", anyOf: ["finance.view", "payment.take"], section: "Finance", description: "Drawer sessions" },
  { href: "/finance/reconciliation", label: "Reconciliation", icon: "scale", permission: "finance.view", section: "Finance", description: "Daily and provider reconciliation" },

  { href: "/analytics", label: "Analytics", icon: "chart", anyOf: ["reports.view", "finance.view", "inventory.view", "purchase.view"], section: "Insights", description: "Sales, menu, stock and finance analytics with rule-based insights" },
  { href: "/analytics/menu-engineering", label: "Menu engineering", icon: "star", permission: "reports.view", anyOf: ["recipe.view"] /* the service also needs recipe.view */, section: "Insights", description: "Stars, plow-horses, puzzles and dogs from real sales and costs" },
  { href: "/analytics/prep-times", label: "Dish prep times", icon: "clock", permission: "kot.view", section: "Insights", description: "How long dishes really take, measured from the KDS" },
  { href: "/analytics/departments", label: "Department costing", icon: "factory", permission: "reports.view", section: "Insights", description: "Department P&L and daily costing" },
  // Shown only to holders of a permission some report needs (REPORT_NAV_PERMISSIONS), so it never opens empty.
  { href: "/reports", label: "Reports", icon: "chart", anyOf: [...REPORT_NAV_PERMISSIONS], section: "Insights", description: "Report center" },
  { href: "/exports", label: "Exports", icon: "download", permission: "export.run", section: "Insights", description: "Background CSV exports" },
  { href: "/anomalies", label: "Anomalies", icon: "alert", permission: "anomaly.view", section: "Insights", description: "Detected operational anomalies" },
  { href: "/notifications", label: "Notifications", icon: "bell", section: "Insights", description: "Your notifications" },

  { href: "/setup", label: "Restaurant setup", icon: "sliders", permission: "org.manage", section: "Admin", description: "Onboarding: menu, recipe drafts and approval, opening stock, completion" },
  { href: "/settings/organization", label: "Organization", icon: "building", anyOf: ["org.manage", "outlet.manage"], section: "Admin", description: "Organization profile" },
  { href: "/settings/outlets", label: "Outlets", icon: "store", anyOf: ["org.manage", "outlet.manage"], section: "Admin", description: "Outlets" },
  { href: "/settings/roles", label: "Roles & permissions", icon: "shield", permission: "org.manage", section: "Admin", description: "Choose what each staff role can do in your restaurant" },
  { href: "/settings/purchasing", label: "Purchasing rules", icon: "sliders", permission: "org.manage", section: "Admin", description: "Who approves a purchase order, by its size: automatic below one amount, two approvers above another" },
  { href: "/settings/integrations", label: "Integrations", icon: "swap", permission: "integration.manage", section: "Admin", description: "Payment gateway, ordering platforms, messaging, accounting export" },
  { href: "/settings/cloud-sync", label: "Cloud sync", icon: "swap", permission: "outlet.manage", section: "Admin", description: "Link the desktop POS to the hosted restaurant, or pair a desktop from the hosted POS", feature: "cloudSync" },
  { href: "/settings/backups", label: "Backups", icon: "shield", permission: "outlet.manage", section: "Admin", description: "Last backup, next backup, the backup drive and what to do when one fails" },
  { href: "/settings/receipts", label: "Receipt templates", icon: "receipt", permission: "settings.receipts", section: "Admin", description: "What bills and receipts show on 58 mm, 80 mm and A4" },
  { href: "/settings/printers", label: "Printers & drawer", icon: "receipt", anyOf: ["outlet.manage", "payment.take"], section: "Admin", description: "Receipt / kitchen printers and the cash drawer" },
  { href: "/settings/closures", label: "Operating calendar", icon: "calendar", anyOf: ["outlet.manage", "dashboard.owner"], section: "Admin", description: "Planned closures the owner view leaves out of comparisons" },
  { href: "/settings/sales-targets", label: "Sales targets", icon: "chart", permission: "dashboard.owner", section: "Admin", description: "Daily net-sales targets shown on the owner view" },
  { href: "/settings/terminals", label: "Terminals", icon: "shield", permission: "outlet.manage", section: "Admin", description: "Tills where staff take over with their PIN; revoke a lost device" },
  { href: "/settings/departments", label: "Departments", icon: "grid", permission: "master.view", section: "Admin", description: "Outlet departments" },
  { href: "/audit", label: "Audit log", icon: "shield", permission: "audit.view", section: "Admin", description: "Who changed what" },
];

export function navAllowed(item: Pick<NavItem, "permission" | "anyOf">, permissions: ReadonlySet<string>): boolean {
  if (item.permission && !permissions.has(item.permission)) return false;
  if (item.anyOf && !item.anyOf.some((p) => permissions.has(p))) return false;
  return true;
}

/** `served`: the edition's features (server/config/edition.ts); entries of any other feature are left out. */
export function visibleNav(permissions: ReadonlySet<string>, items: NavItem[] = NAV_ITEMS, served?: ReadonlySet<Feature>): NavItem[] {
  return items.filter((i) => !i.planned && (!i.feature || !served || served.has(i.feature)) && navAllowed(i, permissions));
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
