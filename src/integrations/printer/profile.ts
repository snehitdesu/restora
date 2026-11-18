/**
 * Printer profiles (V6 3c; docs/v6/KOT_PRINTING_INTELLIGENCE_SPECIFICATION.md §8). Every print is laid out for the
 * printer it goes to: its roll (58 / 80 mm), its characters per line, and (kitchen tickets only) whether item lines are
 * printed double size. Nothing is laid out at a fixed width. Pure functions, no I/O.
 *
 * Characters per line by roll (ESC/POS Font A / Font B, the common thermal printer fonts):
 *  - 58 mm (48 mm printable): Font A 32, Font B 42. Below 24 or above 42 is refused: the text cannot fit the roll.
 *  - 80 mm (72 mm printable): Font A 48 (some printers 42), Font B 64. Below 32 is refused (a 58 mm layout on an 80 mm
 *    roll is a configuration mistake, not a font).
 */
import { DEFAULT_CHARS, PAPER_WIDTHS_MM, PRINTABLE_MM, type PaperWidthMm } from "./html";

export { DEFAULT_CHARS, PAPER_WIDTHS_MM, PRINTABLE_MM, type PaperWidthMm };

/** Characters per line a roll can carry (inclusive). */
export const CHARS_RANGE: Record<PaperWidthMm, { min: number; max: number }> = { 58: { min: 24, max: 42 }, 80: { min: 32, max: 64 } };

export type PrinterProfile = {
  paperWidthMm: PaperWidthMm;
  /** Characters per line: the width every document is laid out to. */
  chars: number;
  printableMm: number;
  /** Kitchen tickets: item lines, table and token in double size (half the columns). Customer documents ignore it. */
  kotDoubleSize: boolean;
};

export const toPaper = (mm: number): PaperWidthMm => (mm === 58 ? 58 : 80);

/** Paper width implied by characters per line when none is given (32 characters or fewer = a 58 mm roll). */
export const paperForChars = (chars: number): PaperWidthMm => (chars <= 32 ? 58 : 80);

/** Why this roll / characters combination cannot print legibly, or null when it can. */
export function widthProblem(paperWidthMm: number, chars: number): string | null {
  const paper = toPaper(paperWidthMm);
  const { min, max } = CHARS_RANGE[paper];
  if (!Number.isInteger(chars) || chars < min || chars > max) {
    return `A ${paper} mm roll prints ${min}–${max} characters per line (usually ${DEFAULT_CHARS[paper]}); ${chars} does not fit`;
  }
  return null;
}

/**
 * Columns of a kitchen ticket: never more than the printer is set to, and at most the printer's standard font on that
 * roll: 42 on 80 mm (EPSON TM-T88V Font A: 512 dots at 180 dpi = 72 mm), 32 on 58 mm. Receipts keep `width`.
 */
export const KOT_MAX_CHARS: Record<PaperWidthMm, number> = { 58: 32, 80: 42 };
export function kotColumns(p: { paperWidthMm: number; width: number }): number {
  return Math.min(p.width, KOT_MAX_CHARS[toPaper(p.paperWidthMm)]);
}

/**
 * Columns of a customer bill. A printer on its Windows driver (the TM-T88V at Coders' Cafe) gets the same standard-font
 * width as the kitchen ticket (42 on 80 mm), printed in the same centred, inset block (html.ts THERMAL_INSET_MM), so
 * the left edge of the bill cannot be lost the way the KOT's was. A network ESC/POS printer lays text out in its own
 * printable area (no page, no driver margins) and keeps its configured width.
 */
export function receiptColumns(p: { paperWidthMm: number; width: number; transport?: string | null }): number {
  return p.transport === "NETWORK_ESCPOS" ? p.width : kotColumns(p);
}

/** The profile of a stored printer. */
export function printerProfile(p: { paperWidthMm: number; width: number; kotDoubleSize?: boolean | null }): PrinterProfile {
  const paper = toPaper(p.paperWidthMm);
  return { paperWidthMm: paper, chars: p.width, printableMm: PRINTABLE_MM[paper], kotDoubleSize: p.kotDoubleSize !== false };
}
