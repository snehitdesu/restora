/**
 * Product content for the public website. Every capability listed here exists
 * in RESTORA Desktop 1.0 (the restaurant app's docs/release-notes.md and
 * docs/archived-features.md); limits are stated where they matter. Features the
 * desktop edition defers (guest QR ordering, online gateways, cloud sync,
 * ordering platforms, phone apps, growth campaigns) are not offered here.
 * Do not add a feature here before it ships.
 */
import type { ScreenName } from "./screens";

export type ModuleSlug = "pos" | "kitchen" | "inventory" | "procurement" | "finance" | "analytics" | "staff" | "integrations";

export type Module = {
  slug: ModuleSlug;
  name: string;
  /** One-line summary for indexes. */
  summary: string;
  headline: string;
  lead: string;
  layout: "wide" | "split" | "phones" | "dark";
  screens: ScreenName[];
  workflow?: { title: string; steps: { name: string; body: string }[] };
  capabilities: { title: string; body: string }[];
  note?: string;
  related: ModuleSlug[];
  metaDescription: string;
  /** The search title, keyword first (the brand is appended): src/site/pages.ts. */
  seoTitle: string;
};

export const MODULES: Module[] = [
  {
    slug: "pos",
    name: "POS",
    summary: "Tables, orders, rounds, payments and bills.",
    headline: "Your restaurant floor. In one view.",
    lead: "Pick a table, see what is running, add a round and send it to the kitchen. Dine-in, takeaway and delivery orders from the same screen, with payments and bills at the end.",
    layout: "wide",
    screens: ["pos", "pos-floor"],
    workflow: {
      title: "An order at the POS",
      steps: [
        { name: "Choose a table", body: "Floors and tables show free or occupied. An occupied table opens its running order." },
        { name: "Build the order", body: "Menu by category with search, veg marks, variants and modifiers, covers and the customer." },
        { name: "Send to kitchen", body: "Each round becomes kitchen tickets for the right stations, printed automatically when a printer is set up." },
        { name: "Take payment", body: "Cash, card terminal or UPI at the counter. Split the bill or take part payments, then print the bill or receipt." },
      ],
    },
    capabilities: [
      { title: "Dine-in, takeaway, delivery", body: "One POS for every order type, with tables and covers for dine-in." },
      { title: "Variants and modifiers", body: "Required and optional modifier groups with price changes, checked by the server." },
      { title: "Rounds", body: "Add items to a running order and fire only the new ones to the kitchen." },
      { title: "Discounts", body: "Order discounts apportioned across lines so tax stays correct." },
      { title: "Split and partial payments", body: "Several payments against one bill, in any mix of methods." },
      { title: "Refunds and voids", body: "Need a manager's fresh password confirmation, and are written to the audit log." },
      { title: "Safe retries", body: "Orders and payments carry idempotency keys, so pressing Pay twice never records the payment twice." },
      { title: "Bills and receipts", body: "Printable bills, and GST-ready invoices issued from the order." },
    ],
    related: ["kitchen", "inventory", "finance"],
    metaDescription: "Restaurant POS and billing in RESTORA: tables, rounds, modifiers, split payments, refunds and KOT printing, for dine-in, takeaway and delivery from one screen.",
    seoTitle: "Restaurant POS and Billing Software",
  },
  {
    slug: "kitchen",
    name: "Kitchen",
    summary: "KOT per station and a kitchen display.",
    headline: "From order to kitchen, without the chaos.",
    lead: "Every round becomes a kitchen order ticket for each station that prepares it. The kitchen display shows tickets as new, in progress and ready.",
    layout: "dark",
    screens: ["kitchen"],
    workflow: {
      title: "A ticket's life",
      steps: [
        { name: "KOT", body: "Sending an order creates one KOT per station: kitchen, bakery, bar, or the stations you define." },
        { name: "Accept", body: "The station accepts the ticket on the kitchen display. Tickets show table, covers, order and elapsed minutes." },
        { name: "Preparing", body: "Cooks start the ticket when they begin cooking." },
        { name: "Ready", body: "The station marks the ticket ready, so food is picked up on time." },
        { name: "Served", body: "The ticket leaves the display. Voided items are recorded, not erased." },
      ],
    },
    capabilities: [
      { title: "Stations", body: "Items route to the station that prepares them. Filter the display by station." },
      { title: "Automatic KOT printing", body: "Print tickets to a network ESC/POS printer per station, with retries when a printer is offline." },
      { title: "Elapsed time", body: "Each ticket shows how long it has been waiting." },
      { title: "Live updates", body: "The display refreshes on its own every few seconds; the interval is adjustable on screen." },
    ],
    related: ["pos", "inventory", "staff"],
    metaDescription: "RESTORA kitchen: a KOT for every station that prepares the order, and a kitchen display system (KDS) showing each ticket as new, in progress, ready and served.",
    seoTitle: "Kitchen Display System (KDS) and KOT Printing",
  },
  {
    slug: "inventory",
    name: "Inventory",
    summary: "Stock, recipes, consumption and wastage.",
    headline: "Know what you have. Know what you use.",
    lead: "Recipes connect the menu to the store. When an order is settled, RESTORA consumes its ingredients, records the movement in the ledger and keeps the stock value at weighted average cost.",
    layout: "split",
    screens: ["inventory", "recipes", "ledger"],
    workflow: {
      title: "How stock moves",
      steps: [
        { name: "Receive", body: "Goods received against a purchase order add stock at the price paid." },
        { name: "Produce", body: "Production batches turn raw materials into prepared items, such as gravies and pastes." },
        { name: "Consume", body: "Each settled sale draws down ingredients through its approved recipe, including sub-recipes." },
        { name: "Count", body: "Stock counts compare what is on the shelf with the ledger and post the variance." },
      ],
    },
    capabilities: [
      { title: "Materials and units", body: "Materials with SKUs, units and conversions, reorder levels and low-stock status." },
      { title: "Recipes with versions", body: "Recipes and sub-recipes are versioned and approved before they drive consumption, with plate costing." },
      { title: "Append-only ledger", body: "Every receipt, issue, transfer, wastage, production and adjustment is a ledger row. Nothing is edited in place." },
      { title: "Wastage", body: "Record wastage with a reason; heavy wastage raises an anomaly." },
      { title: "Issues", body: "Issue stock to the departments that use it, recorded in the ledger." },
      { title: "Unmapped sales", body: "Items sold without a recipe are queued for mapping, so missing consumption is visible." },
    ],
    related: ["procurement", "analytics", "pos"],
    metaDescription: "RESTORA inventory: versioned recipes consume stock when orders settle, with stock counts, wastage, transfers, weighted average cost and an append-only ledger.",
    seoTitle: "Restaurant Inventory and Recipe Management",
  },
  {
    slug: "procurement",
    name: "Procurement",
    summary: "Indent, purchase order, GRN, bill, payment.",
    headline: "From purchase request to vendor payment.",
    lead: "Buying follows one documented path. Each step creates the next, receipts update stock, and what you owe each vendor is always one screen away.",
    layout: "wide",
    screens: ["procurement-po", "procurement-payments"],
    workflow: {
      title: "The procurement path",
      steps: [
        { name: "Indent", body: "A department asks for materials." },
        { name: "Purchase order", body: "The indent becomes a purchase order to a vendor." },
        { name: "GRN", body: "Goods received are checked against the order and posted to stock." },
        { name: "Bill", body: "The vendor's bill is recorded against what was received." },
        { name: "Vendor payment", body: "Payments settle bills; dues and aging show what is outstanding and overdue." },
      ],
    },
    capabilities: [
      { title: "Vendors", body: "Vendor records with the materials each one supplies." },
      { title: "Dues and aging", body: "Outstanding and overdue amounts per vendor." },
      { title: "Price checks", body: "Unusual price changes on receipts raise an anomaly." },
      { title: "Documented trail", body: "Every document links to the one before it." },
    ],
    related: ["inventory", "finance", "analytics"],
    metaDescription: "RESTORA purchasing: indents, purchase orders, goods receipts (GRN), vendor bills and vendor payments in one path, with what you owe each vendor and its aging.",
    seoTitle: "Restaurant Purchasing: Indents, POs and GRN",
  },
  {
    slug: "finance",
    name: "Finance",
    summary: "Invoices, payments, expenses, cash and closing.",
    headline: "From every payment to every rupee.",
    lead: "Payments, refunds, invoices, expenses and cash all land in one place. Close the day with expected against counted cash, and read profit and loss for any period.",
    layout: "split",
    screens: ["finance"],
    capabilities: [
      { title: "GST-ready invoices", body: "Invoices and credit notes numbered without gaps for each financial year, with tax per line." },
      { title: "Payments and refunds", body: "Every payment and refund by method: cash, card terminal and UPI." },
      { title: "Expenses and petty cash", body: "Record expenses by category and keep petty cash balanced." },
      { title: "Cash drawer", body: "Drawer sessions with float, expected cash, counted cash and variance." },
      { title: "Daily closing", body: "Reconcile the day's cash and close it once open orders and drawers are settled." },
      { title: "Profit and loss", body: "Net sales, gross margin, expenses and net profit for a date range." },
      { title: "Vendor dues", body: "What the restaurant owes, from procurement bills and payments." },
      { title: "Accounting export", body: "Export vouchers as CSV or Tally XML for your accountant." },
    ],
    note: "RESTORA produces GST-ready records. It is not a certified GST invoicing system: there is no e-invoicing (IRN or signed QR) and no GSTR filing. Have your accountant review your setup.",
    related: ["analytics", "procurement", "pos"],
    metaDescription: "RESTORA finance: GST-ready invoices and credit notes, payments, expenses, petty cash, the cash drawer, daily closing against counted cash, and profit and loss.",
    seoTitle: "Restaurant Finance: GST Invoices, Cash and P&L",
  },
  {
    slug: "analytics",
    name: "Analytics",
    summary: "Sales, menu, inventory and finance.",
    headline: "Understand your restaurant.",
    lead: "Analytics read the orders, payments and stock movements RESTORA already records. No spreadsheets, no re-entry, and the same numbers everywhere.",
    layout: "wide",
    screens: ["analytics-menu", "analytics-sales", "dashboard"],
    capabilities: [
      { title: "What is selling?", body: "Best sellers by quantity and revenue, by category and by day." },
      { title: "What is moving slowly?", body: "Slow sellers and items with no sales in the period." },
      { title: "What is being wasted?", body: "Wastage by material and reason, and its value." },
      { title: "What are sales doing?", body: "Net sales, orders, average order value, discounts and refunds over time." },
      { title: "What are expenses doing?", body: "Expenses by category against sales, in the profit and loss." },
      { title: "What do we owe vendors?", body: "Vendor dues and overdue amounts from procurement." },
    ],
    note: "Reports cover sales, menu, inventory, procurement and finance, with CSV downloads and background exports for large ranges.",
    related: ["finance", "inventory", "staff"],
    metaDescription: "RESTORA analytics read the orders, payments and stock you already record: sales trends, best and slow sellers, wastage, expenses, vendor dues and CSV exports.",
    seoTitle: "Restaurant Sales Reports and Analytics",
  },
  {
    slug: "staff",
    name: "Staff and roles",
    summary: "One system, a screen for every role.",
    headline: "One system. Every role.",
    lead: "Owners, managers, cashiers and the kitchen each get the screen for their job, and only the permissions their role needs, per outlet.",
    layout: "split",
    screens: ["staff"],
    capabilities: [
      { title: "Roles per outlet", body: "Owner, manager, cashier, captain, kitchen and store roles, scoped to the outlets each person works at." },
      { title: "Attendance, leave and tasks", body: "Shifts, attendance, leave requests and tasks for the team." },
      { title: "Step-up confirmation", body: "Refunds, voids, settings and restores need a fresh password confirmation." },
      { title: "Audit log", body: "Sensitive changes are recorded with who, what and when." },
    ],
    related: ["pos", "kitchen", "analytics"],
    metaDescription: "RESTORA staff management: a screen for each role, permissions per outlet, attendance, leave, tasks, step-up confirmation and an audit log of who did what.",
    seoTitle: "Restaurant Staff Roles and Permissions",
  },
  {
    slug: "integrations",
    name: "Integrations",
    summary: "Printers, cash drawer, messaging, accounting.",
    headline: "Connect RESTORA to the tools around your restaurant.",
    lead: "RESTORA Desktop connects to kitchen and receipt printers, the cash drawer, customer messaging and accounting export. Each connection is labelled with its real status.",
    layout: "split",
    screens: ["integrations", "printers"],
    capabilities: [
      { title: "Status you can trust", body: "Every connection shows its mode in Settings, so a test connection is never mistaken for a live one." },
      { title: "Encrypted secrets", body: "API keys are stored encrypted, per restaurant, never in the browser." },
    ],
    related: ["finance", "kitchen", "pos"],
    metaDescription: "RESTORA integrations: ESC/POS receipt and KOT printers, the cash drawer, Twilio SMS and WhatsApp messages, Tally XML and CSV export, each with its real status.",
    seoTitle: "POS Integrations: Printers, WhatsApp and Tally",
  },
];

export const moduleBySlug = (slug: string) => MODULES.find((m) => m.slug === slug);

export type IntegrationStatus = "live" | "sandbox" | "planned";
export const STATUS_LABEL: Record<IntegrationStatus, string> = { live: "Live", sandbox: "Sandbox", planned: "Coming later" };

/** The real integration catalogue of RESTORA Desktop (the restaurant app's docs/phase7-integrations.md, section 3). */
export const INTEGRATIONS: { name: string; kind: string; status: IntegrationStatus[]; detail: string }[] = [
  { name: "Network ESC/POS printers", kind: "Receipts and KOT", status: ["live"], detail: "Raw ESC/POS over the network: receipts, KOTs per station and paper cut. Verified against a real TCP endpoint; not yet on every printer model." },
  { name: "Cash drawer", kind: "Hardware", status: ["live"], detail: "Opened by the receipt printer's drawer kick." },
  { name: "Accounting export", kind: "Accounting", status: ["live"], detail: "Vouchers as CSV or Tally XML files. No live sync with accounting software yet." },
  { name: "Twilio SMS and WhatsApp", kind: "Customer messaging", status: ["sandbox", "live"], detail: "Order confirmed, order ready and payment received messages, with delivery status. Needs an internet connection. Contract-tested; not yet run against a live Twilio account." },
  { name: "Swiggy and Zomato", kind: "Food aggregators", status: ["planned"], detail: "Not available yet. Platform orders are entered at the POS as delivery orders." },
  { name: "Tally, Zoho Books, QuickBooks sync", kind: "Accounting", status: ["planned"], detail: "Live API sync is not available yet; use the file export." },
];

/** Restaurant types RESTORA Desktop 1.0 genuinely supports, and how. */
export const SOLUTIONS: { name: string; body: string; uses: string[]; modules: ModuleSlug[]; limit?: string }[] = [
  {
    name: "Full-service restaurants",
    body: "Floors and tables, rounds added to a running order, a kitchen that sees every round, and bills at the end.",
    uses: ["Floors, tables and covers", "Rounds on a running order", "KOT per station and kitchen display", "Reservations and waitlist", "Split bills"],
    modules: ["pos", "kitchen", "staff"],
  },
  {
    name: "Cafés and quick service",
    body: "Fast counter orders for takeaway and dine-in, with the kitchen, the stock and the day's cash behind them.",
    uses: ["Takeaway and dine-in orders at the POS", "Bar or counter stations", "UPI, card and cash at the counter", "Recipe-based stock"],
    modules: ["pos", "kitchen", "inventory"],
  },
  {
    name: "Delivery and takeaway kitchens",
    body: "Delivery and takeaway orders at the POS, with recipe costing and stock control behind them.",
    uses: ["Delivery and takeaway order types", "Recipe costing", "Stock and wastage control"],
    modules: ["pos", "inventory", "analytics"],
    limit: "There is no live Swiggy or Zomato connection: platform orders are entered at the POS.",
  },
  {
    name: "Restaurants with a prep or central kitchen",
    body: "Production batches for gravies, pastes and bases, sub-recipes, and issues to the departments that use them.",
    uses: ["Production batches", "Sub-recipes", "Issues to departments"],
    modules: ["inventory", "procurement"],
  },
];
