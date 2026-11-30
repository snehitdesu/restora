/**
 * What a printed kitchen ticket shows (V6 work item 3b; docs/v6/KOT_PRINTING_INTELLIGENCE_SPECIFICATION.md §3–§4).
 *
 * Grouping is a print-time view only. Order lines, KOT lines, totals, tax, inventory and the KDS keep one row per order
 * line; only the paper ticket shows identical preparations once, with the summed quantity.
 *
 * Two lines of the SAME ticket print as one only when the kitchen would make exactly the same thing for both:
 *  - the same menu item (open items without one: the same name),
 *  - the same variant (the variant is also part of the printed name, "Pizza (Large)"),
 *  - the same modifiers and add-ons (as a multiset, order ignored),
 *  - the same preparation note (trimmed; empty and missing are equal),
 *  - the same printed name (a renamed dish never merges with its old name).
 * The station is implied: one ticket per station. Lines of different tickets (stations or rounds) are never merged.
 *
 * Pure functions; no database.
 */
import { D, type Decimalish } from "@/domain/money";

export type KotSourceLine = {
  name: string;
  qty: Decimalish;
  menuItemId?: string | null;
  variantId?: string | null;
  modifiers: string[];
  notes?: string | null;
  /** The dish's allergen labels ("Dairy", "Tree nuts"): the same for every line of one menu item. */
  allergens?: string[];
};

export type KotPrintLine = { name: string; qty: string; modifiers: string[]; notes: string | null; allergens: string[]; lines: number };

const norm = (s: string | null | undefined) => (s ?? "").trim().replace(/\s+/g, " ");

/** The preparation identity of a line (see the module comment). */
export function preparationKey(l: KotSourceLine): string {
  const mods = l.modifiers.map(norm).filter(Boolean).sort();
  return JSON.stringify([l.menuItemId ?? null, l.variantId ?? null, mods, norm(l.notes), norm(l.name)]);
}

/** A quantity as the kitchen reads it: "5", "1.5" (no trailing zeros; 4 places, the precision quantities are stored with). */
export function formatQty(q: Decimalish): string {
  return D(q).toDecimalPlaces(4).toString();
}

/** Group one ticket's live lines (first appearance keeps its place); quantities are summed exactly. */
export function groupKotLines(lines: KotSourceLine[]): KotPrintLine[] {
  const out = new Map<string, { name: string; qty: ReturnType<typeof D>; modifiers: string[]; notes: string | null; allergens: string[]; lines: number }>();
  for (const l of lines) {
    const key = preparationKey(l);
    const qty = D(l.qty);
    const hit = out.get(key);
    if (hit) {
      hit.qty = hit.qty.plus(qty);
      hit.lines += 1;
    } else {
      out.set(key, { name: norm(l.name), qty, modifiers: l.modifiers.map(norm).filter(Boolean), notes: norm(l.notes) || null, allergens: l.allergens ?? [], lines: 1 });
    }
  }
  return [...out.values()].map((g) => ({ ...g, qty: formatQty(g.qty) }));
}

/** The round line of a ticket: the first send is a new order; every later send is an add-on, never folded into it. */
export function roundLabel(round: number | null | undefined): string | null {
  if (!round || round < 1) return null;
  return round === 1 ? "NEW ORDER" : `ADD-ON: ROUND ${round}`;
}
