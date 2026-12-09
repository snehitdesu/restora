/**
 * How long a kitchen ticket has been waiting, as a colour for the KDS (backlog #16, #17).
 * Pure: the caller passes the ticket's sent time and "now". Thresholds default to 10 / 20 minutes
 * and can be set per station.
 */
export type TicketAgeState = "ok" | "warn" | "late";

export type TicketAgeThresholds = { warnMinutes: number; lateMinutes: number };

export const DEFAULT_TICKET_AGE: TicketAgeThresholds = { warnMinutes: 10, lateMinutes: 20 };

export function ticketAgeMinutes(sentAt: Date, now: Date): number {
  return Math.max(0, Math.floor((now.getTime() - sentAt.getTime()) / 60_000));
}

export function ticketAgeState(sentAt: Date, now: Date, thresholds: TicketAgeThresholds = DEFAULT_TICKET_AGE): TicketAgeState {
  if (thresholds.lateMinutes <= thresholds.warnMinutes) throw new Error("lateMinutes must be greater than warnMinutes");
  const age = ticketAgeMinutes(sentAt, now);
  if (age >= thresholds.lateMinutes) return "late";
  if (age >= thresholds.warnMinutes) return "warn";
  return "ok";
}
