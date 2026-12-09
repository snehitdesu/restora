/**
 * What an empty table says when its screen gives no hint of its own (UX fix list 2026-11-25: every empty list should
 * say what it holds and how to add the first one). Keyed by the table's accessible name (DataTable `label`).
 *
 * Each hint also covers a list that is empty only because a filter or search hides its rows, since DataTable cannot
 * tell the two apart.
 */
const FILTERED = "If you expected some, clear the search or filters.";

export const EMPTY_HINTS: Record<string, string> = {
  "Menu items": `Dishes and drinks you sell. Add one with “New item”, or import your menu in Restaurant setup. ${FILTERED}`,
  "Menu categories": "Groups such as Starters, Mains and Beverages that organise the POS menu. Add the first with “New category”.",
  Tables: `The tables on your floor (T1, T2…). Add them with “New table” to take dine-in orders and print table QR codes. ${FILTERED}`,
  Floors: "Areas such as Ground floor or Terrace. Optional: tables work without one.",
  Staff: `People who use RESTORA. Add them with “Add staff”; each gets a role that decides what they can do. ${FILTERED}`,
  Customers: `Guests are saved when the counter adds a phone number to an order, or when they order by QR. ${FILTERED}`,
  Coupons: "Codes guests use for a discount, such as WELCOME10. Create one with “New coupon”.",
  Feedback: `Guest ratings after a visit appear here once feedback requests are on (Growth settings). ${FILTERED}`,
  Reservations: `Table bookings for the chosen day. Add one with “New reservation”. ${FILTERED}`,
  Waitlist: "Walk-in guests waiting for a table. Add them when the restaurant is full.",
  Expenses: `Shop spending such as gas, repairs or rent. Record one with “Record expense”. ${FILTERED}`,
  "Petty cash": "Small cash taken from or added to the drawer, with a reason. Recorded from the cash drawer screen.",
  "Drawer sessions": "Each opening and closing of the cash drawer. One starts when a cashier opens the drawer at the POS.",
  Payments: `Payments taken at the POS for the chosen period. ${FILTERED}`,
  Materials: `Ingredients and supplies you stock, such as milk or coffee beans. Add them here or import them in Restaurant setup. ${FILTERED}`,
  Vendors: `Suppliers you buy from. Add one with “New vendor”. ${FILTERED}`,
  Recipes: `What goes into each dish, so stock is used up as you sell. Add one from a menu item or with “New recipe”. ${FILTERED}`,
  Printers: "Receipt and kitchen printers. Add the counter printer to print bills and KOTs.",
  "Print jobs": "Bills and KOTs sent to printers, newest first. A failed one can be printed again from here.",
  "Print stations": "A counter PC running RESTORA Desktop that prints for the hosted site. Create one, then connect the PC with its code.",
  Outlets: "Your restaurant's branches. Every restaurant has at least one.",
  Notifications: "Alerts for you, such as low ratings or stock running out. You're all caught up.",
  Anomalies: "Unusual activity RESTORA noticed, such as many voids or a cash difference. Nothing unusual right now.",
  "Expiring batches": `Stock that expires soon. Nothing is close to expiry. ${FILTERED}`,
  "Loyalty tiers": "Levels such as Silver and Gold that earn more points. Without tiers every guest earns the standard points.",
  Referrals: "Guests who brought a friend using their referral code. Turn referrals on in Growth settings.",
  Checklists: "Opening and closing checklists for staff. Create a template, then start it each day.",
  Tasks: `Jobs given to staff. ${FILTERED}`,
  "Leave requests": `Staff time-off requests waiting for a decision. ${FILTERED}`,
  Attendance: `Clock-ins and clock-outs for the chosen period. ${FILTERED}`,
  "Purchase orders": `Orders to suppliers. Raise one from the purchase orders screen. ${FILTERED}`,
  "Export jobs": "Reports you asked to download. Start one from any report's Export button.",
  Connections: "Payment gateways, delivery platforms, messaging and accounting you have connected.",
};

/** The hint for an empty table, or undefined. */
export const emptyHintFor = (label: string): string | undefined => EMPTY_HINTS[label];
