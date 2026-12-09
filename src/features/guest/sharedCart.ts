/**
 * Shared QR cart on the guest's phone (roadmap G-18): what is sent to and read from the server, and how a shared cart's
 * lines become this phone's cart lines again. The server keeps dishes only (menu item, size, add-ons, quantity, note);
 * names and estimated prices are rebuilt from this phone's menu, exactly as the item sheet builds them, and the order is
 * priced by the server when it is placed.
 */
import { lineKey, type CartLine } from "@/features/pos/cart";
import { activeGroups, summarizeSelection, type Selection } from "@/features/pos/modifiers";
import type { MenuItemDTO } from "@/features/pos/types";
import { toNumber } from "@/lib/format";

export type SharedItem = { menuItemId: string; variantId?: string; modifierOptionIds?: string[]; qty: number; notes?: string };
export type SharedCartView = { code: string; items: SharedItem[]; version: number; status: string; expiresAt: string };
/**
 * How often a phone in a shared cart reads it again for the others' changes: the others' additions show within 5 s
 * (audit plan I-6), at 15 reads a minute, well inside the guest read limit per IP address (600 a minute, shared by every
 * phone behind one restaurant Wi-Fi or mobile network address).
 */
export const SHARED_POLL_MS = 4000;
/** A burst of taps is sent as one change. */
export const SHARED_SEND_DELAY_MS = 400;

/** This phone's cart lines as the shared cart keeps them. */
export function toSharedItems(lines: CartLine[]): SharedItem[] {
  return lines.map((l) => ({
    menuItemId: l.menuItemId,
    ...(l.variantId ? { variantId: l.variantId } : {}),
    ...(l.modifierOptionIds.length ? { modifierOptionIds: [...l.modifierOptionIds] } : {}),
    qty: l.qty,
    ...(l.notes ? { notes: l.notes } : {}),
  }));
}

/**
 * The shared cart's dishes as this phone's cart lines, named and estimated from this phone's menu. A dish (or size) no
 * longer on the menu is left out; add-ons that are no longer offered are dropped from their line.
 */
export function fromSharedItems(items: SharedItem[], menu: MenuItemDTO[]): CartLine[] {
  const byId = new Map(menu.map((i) => [i.id, i]));
  const out: CartLine[] = [];
  for (const it of items) {
    const item = byId.get(it.menuItemId);
    if (!item) continue;
    const variant = it.variantId ? item.variants.find((v) => v.id === it.variantId && v.active) : undefined;
    if (it.variantId && !variant) continue;
    const groups = activeGroups(item);
    const sel: Selection = {};
    for (const g of groups) {
      const ids = g.options.filter((o) => (it.modifierOptionIds ?? []).includes(o.id)).map((o) => o.id);
      if (ids.length) sel[g.id] = ids;
    }
    const summary = summarizeSelection(groups, sel);
    const line = {
      menuItemId: item.id,
      name: variant ? `${item.name} (${variant.name})` : item.name,
      variantId: variant?.id,
      variantName: variant?.name,
      modifierOptionIds: summary.ids,
      modifierLabels: summary.labels,
      unitPrice: item.effectivePrice + (variant ? toNumber(variant.priceDelta) : 0),
      modifiersPerUnit: summary.perUnit,
      taxPct: toNumber(item.taxPct),
      qty: it.qty,
      // As the item sheet keeps a note: trimmed, and none when empty.
      notes: it.notes?.trim() || undefined,
    };
    out.push({ ...line, key: lineKey(line) });
  }
  return out;
}

/**
 * What a phone compares to tell its own changes from the others': its lines in its own shape. The server may spell the
 * same dishes differently (trimmed notes, an empty add-on list), so a phone never compares its lines with the server's
 * text, only with what it sent or took from the server.
 */
export function syncKey(lines: CartLine[]): string {
  return JSON.stringify(toSharedItems(lines));
}

/** Joining from a link: this phone's own dishes are added to the shared cart (the same dish adds up, within the limits). */
export function mergeLines(theirs: CartLine[], mine: CartLine[], maxQty: number, maxLines: number): CartLine[] {
  const out = theirs.map((l) => ({ ...l }));
  for (const l of mine) {
    const same = out.find((x) => x.key === l.key);
    if (same) same.qty = Math.min(maxQty, same.qty + l.qty);
    else if (out.length < maxLines) out.push({ ...l });
  }
  return out;
}

/** The link a guest sends to the others at the table. */
export function shareLink(origin: string, base: string, code: string): string {
  return `${origin}${base}?cart=${encodeURIComponent(code)}`;
}
