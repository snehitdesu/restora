/**
 * Kitchen-ticket items as printed (src/integrations/printer/escpos.ts qtyLines): the quantity on both ends of the
 * item's first line, the name continuing on lines indented under it:
 *   "5(X) Paneer      5(X)"
 *   "     Butter Masala"
 * A first line whose two quantities differ is not an item line. Modifier ("    + ...") and note ("    NOTE: ...")
 * lines are indented less than the name and end the item.
 */
export type PrintedKotItem = { qty: string; name: string; void: boolean; lines: string[] };

export function kotItems(text: string): PrintedKotItem[] {
  const lines = text.split("\n");
  const out: PrintedKotItem[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^(VOID )?(\S+)\(X\)(?: (.*?))?\s+(\S+)\(X\)$/.exec(lines[i].trimEnd());
    if (!m || m[2] !== m[4]) continue;
    const lead = `${m[1] ?? ""}${m[2]}(X) `;
    const parts = [(m[3] ?? "").trim()].filter(Boolean);
    const own = [lines[i]];
    let j = i + 1;
    while (j < lines.length && lines[j].startsWith(" ".repeat(lead.length)) && lines[j].trim()) {
      parts.push(lines[j].trim());
      own.push(lines[j]);
      j++;
    }
    out.push({ qty: m[2], name: parts.join(" "), void: Boolean(m[1]), lines: own });
  }
  return out;
}

/** "5 Paneer Butter Masala" per printed (non-VOID) item, in ticket order. */
export const kotItemList = (text: string) => kotItems(text).filter((i) => !i.void).map((i) => `${i.qty} ${i.name}`);
/** The same for the lines of a VOID slip. */
export const kotVoidList = (text: string) => kotItems(text).filter((i) => i.void).map((i) => `${i.qty} ${i.name}`);
