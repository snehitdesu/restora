/**
 * Floor-plan tile colour (Owner spec): green = available, amber = occupied (running timer + bill so far),
 * red = bill printed (waiting for payment). Reserved and cleaning tables are neither free nor eating: they get
 * their own calm colours so a host never seats a party at them by mistake.
 * Pure, so the rule is unit-tested and the same on every screen that draws a table.
 */
export type TableBand = "available" | "occupied" | "billed" | "reserved" | "cleaning";

const BAND_BY_STATUS: Record<string, TableBand> = {
  AVAILABLE: "available",
  OCCUPIED: "occupied",
  ORDERING: "occupied",
  PREPARING: "occupied",
  READY: "occupied",
  // The guest asked for the bill, but it is not printed yet: still occupied.
  BILL_REQUESTED: "occupied",
  BILLED: "billed",
  RESERVED: "reserved",
  CLEANING: "cleaning",
};

export function tableBand(status: string): TableBand {
  return BAND_BY_STATUS[status] ?? "occupied";
}

export const TABLE_BAND_LABEL: Record<TableBand, string> = {
  available: "Available",
  occupied: "Occupied",
  billed: "Bill printed",
  reserved: "Reserved",
  cleaning: "Cleaning",
};

/** Running bill and seated-since for a table, from its unsettled orders (oldest order starts the timer). */
export function tableActivity(orders: Array<{ total: string | number; createdAt: string }>): { bill: number; since: string | null } {
  let bill = 0;
  let since: string | null = null;
  for (const o of orders) {
    const t = Number(o.total);
    if (Number.isFinite(t)) bill += t;
    if (!since || new Date(o.createdAt).getTime() < new Date(since).getTime()) since = o.createdAt;
  }
  return { bill: Math.round(bill * 100) / 100, since };
}
