/**
 * Kitchen-ticket items as printed (src/integrations/printer/escpos.ts kotDoc, Owner format 2026-11-19): the name,
 * with the quantity ending the item's first line, the rest of a long name on the lines under it:
 *   "Paneer Butter Masala                  x5"
 *   "Hyderabadi Dum Biryani Special       x12"
 *   "Family Pack"
 * A VOID slip prefixes the first line with "VOID " and indents the rest of the name under the name. Add-on
 * ("  + ...") and note ("  Note: ...") lines, rules and blank lines end the item.
 */
export type PrintedKotItem = { qty: string; name: string; void: boolean; lines: string[] };

const ITEM = /^(VOID )?(.*?)\s*\bx(\d+(?:\.\d+)?)$/;
const ENDS_ITEM = (l: string) => !l.trim() || /^-+$/.test(l.trim()) || /^\s*\+ /.test(l) || /^\s*Note:/i.test(l) || /^DO NOT PREPARE$/.test(l.trim());

export function kotItems(text: string): PrintedKotItem[] {
  const lines = text.split("\n");
  const out: PrintedKotItem[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = ITEM.exec(lines[i].trimEnd());
    if (!m || /^(KOT No|Time|Sent|Cancelled|Bill No|Date):/.test(lines[i])) continue;
    const parts = [(m[2] ?? "").trim()].filter(Boolean);
    const own = [lines[i]];
    let j = i + 1;
    while (j < lines.length && !ENDS_ITEM(lines[j]) && !ITEM.test(lines[j].trimEnd())) {
      parts.push(lines[j].trim());
      own.push(lines[j]);
      j++;
    }
    out.push({ qty: m[3], name: parts.join(" "), void: Boolean(m[1]), lines: own });
    i = j - 1;
  }
  return out;
}

/** "5 Paneer Butter Masala" per printed (non-VOID) item, in ticket order. */
export const kotItemList = (text: string) => kotItems(text).filter((i) => !i.void).map((i) => `${i.qty} ${i.name}`);
/** The same for the lines of a VOID slip. */
export const kotVoidList = (text: string) => kotItems(text).filter((i) => i.void).map((i) => `${i.qty} ${i.name}`);
