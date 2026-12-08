/**
 * KDS board logic, derived from the backend's KOT lifecycle (KOT_TRANSITIONS):
 *   NEW -> ACCEPTED -> PREPARING -> READY -> SERVED   (any pre-READY state -> CANCELLED)
 *   READY -> PREPARING is the recall of a ticket marked ready by mistake.
 * Columns group live statuses; SERVED/CANCELLED tickets leave the board.
 */
import { KOT_TRANSITIONS, canTransition, isKotRecall, type KOTStatus } from "@/constants/enums";

export type KdsTicket = {
  id: string;
  number: number;
  status: KOTStatus;
  createdAt: string;
  orderId: string;
  station: { id: string; name: string } | null;
  order: { id: string; channel: string; source: string; covers: number; notes: string | null; createdAt: string; paidAt?: string | null; table: { code: string } | null; token?: string | null } | null;
  items: Array<{ id: string; name: string; qty: string | number; status: string; notes: string | null; orderItem: { menuItemId?: string | null; notes: string | null; modifiers: Array<{ name: string }>; menuItem?: { allergens: string | null } | null } | null }>;
};

/**
 * The guest has already paid but the kitchen has not started: a counter or takeaway customer standing at the till.
 * Said in words on the card (never by colour alone) so a paid ticket is not left sitting in NEW.
 */
export function isPaidNotStarted(ticket: Pick<KdsTicket, "status" | "order">): boolean {
  return Boolean(ticket.order?.paidAt) && (ticket.status === "NEW" || ticket.status === "ACCEPTED");
}

/** Owner decision 2026-11-28: a paid ticket the kitchen has not started is flagged strongly after this many minutes. */
export const PAID_WAIT_ESCALATE_MIN = 3;

/**
 * Whole minutes a paid ticket has waited unstarted, counted from the later of "sent to the kitchen" and "paid" (a guest
 * who paid a few minutes after ordering has not waited since the order). null when the ticket is not paid-and-unstarted.
 */
export function paidWaitMinutes(ticket: Pick<KdsTicket, "status" | "createdAt" | "order">, now: number): number | null {
  if (!isPaidNotStarted(ticket)) return null;
  const since = Math.max(new Date(ticket.createdAt).getTime(), new Date(ticket.order!.paidAt!).getTime());
  return Math.max(0, Math.floor((now - since) / 60_000));
}

export const paidWaitIsOverdue = (minutes: number | null): boolean => minutes !== null && minutes >= PAID_WAIT_ESCALATE_MIN;

/**
 * How long a ticket has waited since it was sent, as the colour of its top header (Owner spec): green under 5 minutes,
 * amber from 5 up to 10, red after 10. Independent of the per-dish prep expectations (ticketLateness), which still
 * flag "Running late"; this band is the at-a-glance signal across the kitchen. Each band also has a word, so it is
 * never told by colour alone.
 */
export type WaitBand = "fresh" | "waiting" | "overdue";
export const WAIT_BAND_MINUTES = { amberFrom: 5, redFrom: 10 } as const;
export const WAIT_BAND_LABEL: Record<WaitBand, string> = { fresh: "On time", waiting: "Waiting", overdue: "Overdue" };

export function waitBand(createdAt: string | Date, now: number): WaitBand {
  const minutes = (now - new Date(createdAt).getTime()) / 60_000;
  if (!(minutes >= WAIT_BAND_MINUTES.amberFrom)) return "fresh"; // also covers clock skew (a ticket "from the future")
  return minutes >= WAIT_BAND_MINUTES.redFrom ? "overdue" : "waiting";
}

export const KDS_COLUMNS: Array<{ id: "new" | "progress" | "ready"; title: string; statuses: KOTStatus[] }> = [
  { id: "new", title: "New", statuses: ["NEW"] },
  { id: "progress", title: "In progress", statuses: ["ACCEPTED", "PREPARING"] },
  { id: "ready", title: "Ready", statuses: ["READY"] },
];

export function groupTickets(tickets: KdsTicket[]): Record<"new" | "progress" | "ready", KdsTicket[]> {
  const out = { new: [] as KdsTicket[], progress: [] as KdsTicket[], ready: [] as KdsTicket[] };
  for (const col of KDS_COLUMNS) {
    out[col.id] = tickets.filter((t) => col.statuses.includes(t.status)).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.number - b.number);
  }
  return out;
}

const FORWARD: Partial<Record<KOTStatus, { to: KOTStatus; label: string }>> = {
  NEW: { to: "ACCEPTED", label: "Accept" },
  ACCEPTED: { to: "PREPARING", label: "Start" },
  PREPARING: { to: "READY", label: "Ready" },
  READY: { to: "SERVED", label: "Served" },
};

/** The one-tap forward action for a ticket (only if the backend allows that transition). */
export function primaryAction(status: KOTStatus): { to: KOTStatus; label: string } | null {
  const a = FORWARD[status];
  return a && canTransition(KOT_TRANSITIONS, status, a.to) ? a : null;
}

export function canCancel(status: KOTStatus): boolean {
  return canTransition(KOT_TRANSITIONS, status, "CANCELLED");
}

/** "Not ready": take back a ticket that was marked ready by mistake (only if the backend allows that move). */
export const RECALL_ACTION = { to: "PREPARING", label: "Not ready" } as const satisfies { to: KOTStatus; label: string };
export function canRecall(status: KOTStatus): boolean {
  return isKotRecall(status, RECALL_ACTION.to) && canTransition(KOT_TRANSITIONS, status, RECALL_ACTION.to);
}

/** Visual urgency by ticket age (minutes). */
export function urgency(createdAt: string, now: number = Date.now(), thresholds = { warn: 10, late: 20 }): "normal" | "warn" | "late" {
  const mins = (now - new Date(createdAt).getTime()) / 60000;
  return mins >= thresholds.late ? "late" : mins >= thresholds.warn ? "warn" : "normal";
}

// ---------------- measured expectations and late tickets ----------------

/** Median minutes (measured by `dishPrepTimes`) a dish usually takes, only for dishes with enough tickets behind them. */
export type PrepExpectations = { byItem: Record<string, number>; byName: Record<string, number> };
export const NO_EXPECTATIONS: PrepExpectations = { byItem: {}, byName: {} };

export function expectationsFrom(dishes: Array<{ menuItemId: string | null; name: string; medianMinutes: number; reliable: boolean }>): PrepExpectations {
  const out: PrepExpectations = { byItem: {}, byName: {} };
  for (const d of dishes) {
    if (!d.reliable) continue;
    if (d.menuItemId) out.byItem[d.menuItemId] = d.medianMinutes;
    else out.byName[d.name] = d.medianMinutes;
  }
  return out;
}

/** A ticket is expected to be ready when its slowest dish usually is. Null when no dish on it has a measured time. */
export function expectedMinutes(t: KdsTicket, ex: PrepExpectations): number | null {
  let slowest: number | null = null;
  for (const i of t.items) {
    const m = (i.orderItem?.menuItemId ? ex.byItem[i.orderItem.menuItemId] : undefined) ?? ex.byName[i.name];
    if (m !== undefined && (slowest === null || m > slowest)) slowest = m;
  }
  return slowest;
}

export type Lateness = { level: "normal" | "warn" | "late"; expected: number | null; elapsed: number };

/**
 * Warn once the ticket has waited as long as it usually takes; late at half as long again (and at least 3 minutes over),
 * so the kitchen hears about it before the guest asks. Dishes without a measured time fall back to the fixed 10 / 20
 * minute line. Tickets already READY are waiting to be served, not to be cooked: they are never "late" for the kitchen.
 */
export function ticketLateness(t: KdsTicket, now: number, ex: PrepExpectations = NO_EXPECTATIONS): Lateness {
  const elapsed = (now - new Date(t.createdAt).getTime()) / 60000;
  if (t.status === "READY") return { level: "normal", expected: null, elapsed };
  const expected = expectedMinutes(t, ex);
  if (expected === null) return { level: urgency(t.createdAt, now), expected: null, elapsed };
  const late = Math.max(expected * 1.5, expected + 3);
  return { level: elapsed >= late ? "late" : elapsed >= expected ? "warn" : "normal", expected, elapsed };
}

/** What the banner says: tickets past their late line, and tickets that have reached their usual time. */
export function lateSummary(tickets: KdsTicket[], now: number, ex: PrepExpectations = NO_EXPECTATIONS): { late: number; due: number } {
  let late = 0;
  let due = 0;
  for (const t of tickets) {
    const l = ticketLateness(t, now, ex).level;
    if (l === "late") late++;
    else if (l === "warn") due++;
  }
  return { late, due };
}

/** Dishes are ticked one by one only while the ticket is being prepared (roadmap G-11). */
export const canTickItems = (status: KOTStatus): boolean => status === "PREPARING";
export const isItemDone = (status: string): boolean => status === "READY" || status === "SERVED";
/** "3 of 5 done": cancelled dishes are not counted. */
export function itemProgress(ticket: Pick<KdsTicket, "items">): { done: number; total: number } {
  const live = ticket.items.filter((i) => i.status !== "CANCELLED");
  return { done: live.filter((i) => isItemDone(i.status)).length, total: live.length };
}

/**
 * Tickets that have just become late (roadmap G-12): what the late chime sounds for. `announced` holds the tickets this
 * board already knows are late; null means it has not looked yet, so the first look learns them silently (opening the
 * board, changing station or new measured times never sound a burst for tickets that were already late). Only tickets
 * late now are kept, so the set stays as small as the board.
 */
export function newlyLate(announced: Set<string> | null, tickets: KdsTicket[], now: number, ex: PrepExpectations = NO_EXPECTATIONS): { fresh: string[]; announced: Set<string> } {
  const late = tickets.filter((t) => ticketLateness(t, now, ex).level === "late").map((t) => t.id);
  return { fresh: announced === null ? [] : late.filter((id) => !announced.has(id)), announced: new Set(late) };
}

/** Shown wherever a common-QR order has no table yet (KDS, POS). */
export const NO_TABLE_YET = "no table yet";

/** A guest QR order that staff have not given a table: shown apart on the KDS so nobody guesses where it goes. */
export function needsTable(t: KdsTicket): boolean {
  return Boolean(t.order && t.order.channel === "QR" && !t.order.table);
}

export function ticketLabel(t: KdsTicket): string {
  if (!t.order) return "Order";
  if (t.order.channel === "DINE_IN") return t.order.table ? `Table ${t.order.table.code}` : "Dine-in";
  // A guest's QR order: from a table's own QR code, or from the restaurant's common QR, which
  // carries no table until staff assign one (never guessed from another order).
  if (t.order.channel === "QR") return t.order.table ? `Table ${t.order.table.code} · QR` : `QR · ${NO_TABLE_YET}`;
  return t.order.channel.replace("_", " ").toLowerCase().replace(/^\w/, (c) => c.toUpperCase());
}

/** How long a ticket that arrived while the board was open is highlighted as just in. */
export const ARRIVAL_HIGHLIGHT_MS = 60_000;

/** The board's memory of which tickets it has shown, and when the ones that arrived while it was open first appeared. */
export type Arrivals = { seen: Set<string>; arrivedAt: Map<string, number> };

/**
 * Track arrivals across polls. The first load is what was already on the board: nothing is highlighted. After that a
 * ticket not seen before arrived now, and stays highlighted for ARRIVAL_HIGHLIGHT_MS or until it leaves NEW (someone
 * accepted it). Presentation only: the ticket's status and lifecycle are the server's.
 */
export function trackArrivals(prev: Arrivals | null, tickets: KdsTicket[], now: number): Arrivals {
  if (!prev) return { seen: new Set(tickets.map((t) => t.id)), arrivedAt: new Map() };
  const seen = new Set(prev.seen);
  const arrivedAt = new Map<string, number>();
  for (const t of tickets) {
    const at = prev.seen.has(t.id) ? prev.arrivedAt.get(t.id) : now;
    seen.add(t.id);
    if (at !== undefined && t.status === "NEW" && now - at < ARRIVAL_HIGHLIGHT_MS) arrivedAt.set(t.id, at);
  }
  return { seen, arrivedAt };
}

/** Is the ticket still highlighted as just in at `now`? */
export function isJustIn(a: Arrivals | null, ticket: KdsTicket, now: number): boolean {
  const at = a?.arrivedAt.get(ticket.id);
  return at !== undefined && ticket.status === "NEW" && now - at < ARRIVAL_HIGHLIGHT_MS;
}
