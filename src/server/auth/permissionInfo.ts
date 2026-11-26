/**
 * Plain-language descriptions of every permission, for the staff screens' "This person will be able to…" summary
 * (Stage A5). Pure data; the scope class comes from rbac.PERMISSION_SCOPE, the single source the services use.
 * Typed as Record<Permission, …> so a new permission cannot be added without a description.
 */
import { OWNER_ONLY, PERMISSIONS, permissionScope, type Permission, type PermissionScope } from "@/server/auth/rbac";

export const PERMISSION_LABELS: Record<Permission, string> = {
  "org.manage": "Run the organization: its settings, outlets, setup and purchasing rules",
  "outlet.manage": "Manage the outlet: hours and contact details, floors and tables, printers, terminals and backups",
  "settings.receipts": "Change what bills and receipts show (templates for 58 mm, 80 mm and A4); amounts are never affected",
  "outlet.structure": "Change an outlet's code, timezone, GSTIN, invoice series or active state",
  "staff.manage": "Create staff accounts, assign roles, issue set-up links, deactivate accounts and reset PINs",
  "staff.schedule": "Run shifts: roster, attendance, leave decisions and the team list",
  "role.manage": "Grant and remove organization-wide roles",
  "master.view": "See materials, units and departments",
  "master.manage": "Edit materials, units and conversions",
  "vendor.view": "See suppliers and their contacts",
  "vendor.manage": "Add suppliers, edit their contacts and link the materials they supply",
  "vendor.approve": "Approve or re-activate suppliers, lift a blacklist, and see or change supplier bank, IFSC, UPI and GSTIN",
  "purchase.view": "See purchase orders, goods receipts, bills, prices and reorder suggestions",
  "purchase.create": "Raise purchase orders, quotation requests and reorders",
  "indent.create": "Raise indents asking the store for stock",
  "purchase.approve": "Approve purchase orders and indents",
  "grn.create": "Receive goods (GRN) into stock",
  "bill.manage": "Book and cancel supplier bills",
  "vendor.pay": "Pay suppliers and reverse supplier payments",
  "inventory.view": "See stock, the ledger, transfers, counts, wastage and production",
  "inventory.issue": "Issue stock to departments",
  "inventory.transfer": "Transfer stock between outlets",
  "inventory.count": "Run stock counts",
  "inventory.wastage": "Record wastage",
  "inventory.produce": "Record production batches and dish production",
  "inventory.adjust": "Adjust stock and record opening stock",
  "inventory.approve_adjustment": "Approve large stock adjustments, wastage and count variances",
  "recipe.view": "See recipes",
  "recipe.manage": "Create and edit recipe drafts and versions, and discard drafts",
  "recipe.approve": "Approve, activate and retire production recipe versions, and switch batch production",
  "menu.view": "See the menu",
  "menu.manage": "Change the organization menu: items, base prices, tax rates, variants, modifiers and categories",
  "menu.price_override": "Set this outlet's own selling price for a dish",
  "menu.availability": "Mark dishes sold out or not offered at this outlet",
  "order.view": "See orders and bills",
  "order.create": "Take orders",
  "order.modify": "Change open orders: items, tables, splits and merges",
  "order.cancel": "Cancel orders and remove voided items",
  "order.discount": "Give discounts and apply coupons",
  "payment.take": "Take payments, open and close the cash drawer, and issue invoices",
  "payment.refund": "Refund payments",
  "kot.view": "See kitchen tickets",
  "kot.update": "Move kitchen tickets through the kitchen",
  "kot.serve": "Mark ready tickets as served",
  "finance.view": "See payments, refunds, expenses, closings and profit and loss",
  "finance.reconcile": "Close the day, reconcile and record bank deposits",
  "finance.petty_cash": "Record petty cash",
  "expense.manage": "Record and void expenses",
  "expense.configure": "Configure expense categories",
  "customer.view": "Look up one guest by their full phone number, with their visits and loyalty",
  "customer.manage": "Add guests and edit their details and consent",
  "customer.export": "See and download the whole customer and loyalty lists",
  "loyalty.manage": "Adjust, redeem and expire loyalty points",
  "growth.view": "See coupons, campaigns, feedback trends and growth settings",
  "growth.manage": "Run coupons, campaigns, loyalty tiers and growth settings",
  "reservation.manage": "Take bookings, walk-ins and the waitlist",
  "reports.view": "See sales, cost and operations reports",
  "dashboard.owner": "See the Owner Dashboard headlines (net sales, order value, recipe coverage, collected against billed)",
  "anomaly.view": "See detected anomalies",
  "anomaly.resolve": "Acknowledge and resolve anomalies",
  "task.view": "See tasks and checklists",
  "task.manage": "Create, assign and verify tasks and checklists",
  "audit.view": "Read the audit log",
  "integration.manage": "Connect payment, ordering-platform, messaging and accounting integrations",
  "export.run": "Download reports as CSV",
};

/** Powers that move money, change who can do what, or expose personal or bank data: shown first and highlighted. */
export const SENSITIVE_PERMISSIONS: ReadonlySet<Permission> = new Set<Permission>([
  "org.manage", "outlet.structure", "staff.manage", "role.manage", "vendor.approve", "vendor.pay", "recipe.approve", "menu.manage",
  "payment.refund", "order.cancel", "order.discount", "finance.reconcile", "inventory.approve_adjustment", "purchase.approve",
  "customer.export", "integration.manage", "audit.view", "export.run",
]);

export type PermissionInfo = { permission: Permission; label: string; scope: PermissionScope; sensitive: boolean; ownerOnly: boolean; condition: string | null };

/** The condition a scope puts on holding a permission, in words. */
function conditionFor(p: Permission, scope: PermissionScope): string | null {
  if (OWNER_ONLY.includes(p)) return "Owner only";
  if (scope === "org-admin") return "Only with an organization-wide role";
  if (scope === "catalogue") return "Shared by every outlet: only with an organization-wide role, or this permission at every outlet";
  return null;
}

export function permissionInfo(p: Permission): PermissionInfo {
  const scope = permissionScope(p);
  return { permission: p, label: PERMISSION_LABELS[p], scope, sensitive: SENSITIVE_PERMISSIONS.has(p), ownerOnly: OWNER_ONLY.includes(p), condition: conditionFor(p, scope) };
}

export const ALL_PERMISSION_INFO: PermissionInfo[] = PERMISSIONS.map(permissionInfo);
