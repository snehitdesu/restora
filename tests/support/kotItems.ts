/**
 * Kitchen-ticket items as printed (src/integrations/printer/escpos.ts kotDoc, Owner sample 2026-11-22): the quantity
 * then "x", then the name; the rest of a long name continues under the name, indented past the quantity:
 *   "5x Paneer Butter Masala"
 *   "12x Hyderabadi Dum Biryani Special"
 *   "    Family Pack"
 * A VOID slip prefixes the first line with "VOID ". Add-on and note lines ("   >> ..."), the order note ("Note: ..."),
 * rules, blank lines and the "Total Items" footer end the item.
 */
export type PrintedKotItem = { qty: string; name: string; void: boolean; lines: string[] };

const ITEM = /^(VOID )?(\d+(?:\.\d+)?)x (.*)$/;
const ENDS_ITEM = (l: string) =>
  !l.trim() || /^-+$/.test(l.trim()) || /^\s*>> /.test(l) || /^\s*Note:/i.test(l) || /^DO NOT PREPARE$/.test(l.trim()) || /^Total Items:/.test(l.trim());

export function kotItems(text: string): PrintedKotItem[] {
  const lines = text.split("\n");
  const out: PrintedKotItem[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = ITEM.exec(lines[i].trimEnd());
    if (!m) continue;
    const parts = [(m[3] ?? "").trim()].filter(Boolean);
    const own = [lines[i]];
    let j = i + 1;
    while (j < lines.length && !ENDS_ITEM(lines[j]) && !ITEM.test(lines[j].trimEnd())) {
      parts.push(lines[j].trim());
      own.push(lines[j]);
      j++;
    }
    out.push({ qty: m[2], name: parts.join(" "), void: Boolean(m[1]), lines: own });
    i = j - 1;
  }
  return out;
}

/** "5 Paneer Butter Masala" per printed (non-VOID) item, in ticket order. */
export const kotItemList = (text: string) => kotItems(text).filter((i) => !i.void).map((i) => `${i.qty} ${i.name}`);
/** The same for the lines of a VOID slip. */
export const kotVoidList = (text: string) => kotItems(text).filter((i) => i.void).map((i) => `${i.qty} ${i.name}`);
