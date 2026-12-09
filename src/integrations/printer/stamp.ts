/**
 * Date and time as printed on bills and kitchen tickets (Owner format, 2026-11-19): "Date: 19/11/2026",
 * "Time: 08:40 PM". Always in the OUTLET's timezone (never the PC's or the server's). Pure.
 */
export type Stamp = { date: string; time: string };

export function stamp(at: Date | string, timeZone: string): Stamp {
  const parts = new Intl.DateTimeFormat("en-IN", {
    timeZone,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  }).formatToParts(new Date(at));
  const get = (t: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === t)?.value ?? "";
  // en-IN writes the period as "am" / "pm"; some ICU builds write "a.m." — normalise to "AM" / "PM".
  const period = get("dayPeriod").replace(/\./g, "").toUpperCase();
  const hour = get("hour").padStart(2, "0");
  return { date: `${get("day")}/${get("month")}/${get("year")}`, time: `${hour}:${get("minute")}${period ? ` ${period}` : ""}` };
}
