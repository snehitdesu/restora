/**
 * ESC/POS rendering (pure functions — no I/O). Produces the printer byte stream
 * for receipts, kitchen tickets, test pages and the cash-drawer kick from the
 * same Bill / KOT data the screens use, so a paper receipt never differs from
 * the on-screen bill. Text is reduced to printable ASCII (₹ → "Rs.") because
 * thermal printers' default code page has no rupee sign.
 */
import type { Bill, PaymentAck } from "@/server/services/bill";
import { DEFAULT_RECEIPT_TEMPLATE, stripControl, type ReceiptTemplateConfig } from "@/domain/receiptTemplate";
import type { Stamp } from "./stamp";

export { stamp, type Stamp } from "./stamp";

export const ESC = {
  init: [0x1b, 0x40],
  boldOn: [0x1b, 0x45, 0x01],
  boldOff: [0x1b, 0x45, 0x00],
  center: [0x1b, 0x61, 0x01],
  left: [0x1b, 0x61, 0x00],
  doubleOn: [0x1d, 0x21, 0x11],
  doubleOff: [0x1d, 0x21, 0x00],
  /** ESC G n — double-strike: each dot row is printed twice, a darker ticket on printers that support it (others ignore it). */
  doubleStrikeOn: [0x1b, 0x47, 0x01],
  doubleStrikeOff: [0x1b, 0x47, 0x00],
  feed3: [0x1b, 0x64, 0x03],
  /** GS V B 0 — feed and partial cut. */
  cut: [0x1d, 0x56, 0x42, 0x00],
  /** ESC p m t1 t2 — pulse drawer pin 2 for 50 ms on / 500 ms off. */
  drawerKick: [0x1b, 0x70, 0x00, 0x19, 0xfa],
} as const;

export function ascii(s: string): string {
  return s.replace(/₹/g, "Rs.").normalize("NFKD").replace(/[^\x20-\x7e\n]/g, "");
}

const pad = (left: string, right: string, width: number) => {
  const l = ascii(left);
  const r = ascii(right);
  if (l.length + r.length + 1 > width) return `${l.slice(0, Math.max(0, width - r.length - 1))} ${r}`;
  return l + " ".repeat(width - l.length - r.length) + r;
};
/** Word-wrap to `width` columns, keeping the text's leading indent on every line ("   + Extra cheese"). */
const wrap = (s: string, width: number) => {
  const text = ascii(s);
  const indent = /^ */.exec(text)![0].slice(0, Math.max(0, width - 8));
  const room = width - indent.length;
  const words = text.trim().split(/\s+/).filter(Boolean);
  const out: string[] = [];
  let line = "";
  for (const w of words) {
    if ((line + " " + w).trim().length > room) {
      if (line) out.push(indent + line);
      line = w.slice(0, room);
    } else line = (line + " " + w).trim();
  }
  if (line) out.push(indent + line);
  return out;
};

/**
 * Lines of double-size text (ESC/POS GS ! 0x11: each character twice as wide) take half the columns, so a long name is
 * wrapped at width / 2 instead of being broken mid-word by the printer (or running past the edge of a Windows page).
 */
const bigLines = (s: string, width: number, style: { bold?: boolean; center?: boolean } = {}) =>
  wrap(s, Math.max(1, Math.floor(width / 2))).map((text) => ({ text, big: true, ...style }));
/** A label and its amount: a label too long for one line wraps (never cut off), the amount ends the last line. */
const amountLines = (label: string, amount: string, width: number) => {
  const lines = wrap(label, width);
  const last = lines.pop() ?? "";
  const tail = ascii(last).length + ascii(amount).length + 1 <= width ? [pad(last, amount, width)] : [last, pad("", amount, width)];
  return [...lines, ...tail].map((text) => ({ text }));
};
const centered = (s: string, width: number) => wrap(s, width).map((text) => ({ text, center: true }));

/** A document is a list of text lines with optional styling; `bytes()` turns it into ESC/POS. */
export type Doc = Array<{ text?: string; bold?: boolean; center?: boolean; big?: boolean; raw?: readonly number[] }>;

/**
 * `doubleStrike` (kitchen tickets): the whole ticket is printed double-strike, so it stays legible on a kitchen printer
 * with a weak head or low density. Receipts, bills and acknowledgments never set it (their bytes are unchanged).
 */
export function bytes(doc: Doc, opts: { cut?: boolean; kickDrawer?: boolean; doubleStrike?: boolean } = {}): Buffer {
  const out: number[] = [...ESC.init];
  if (opts.doubleStrike) out.push(...ESC.doubleStrikeOn);
  for (const l of doc) {
    if (l.raw) {
      out.push(...l.raw);
      continue;
    }
    out.push(...(l.center ? ESC.center : ESC.left), ...(l.bold ? ESC.boldOn : ESC.boldOff), ...(l.big ? ESC.doubleOn : ESC.doubleOff));
    out.push(...Buffer.from(ascii(l.text ?? "") + "\n", "ascii"));
  }
  out.push(...ESC.boldOff, ...ESC.doubleOff, ...ESC.left);
  if (opts.doubleStrike) out.push(...ESC.doubleStrikeOff);
  if (opts.kickDrawer) out.push(...ESC.drawerKick);
  if (opts.cut !== false) out.push(...ESC.feed3, ...ESC.cut);
  return Buffer.from(out);
}

/** Human-readable text of a document (stored on the PrintJob; shown for simulated prints). */
export function plain(doc: Doc): string {
  return doc.filter((l) => !l.raw).map((l) => ascii(l.text ?? "")).join("\n");
}

const rs = (v: string | number) => `Rs.${Number(v).toFixed(2)}`;

/** Money as printed on the bill: plain figures with two decimals, like the Owner's sample ("220.00"). */
const amt = (v: string | number) => Number(v).toFixed(2);
/** A quantity as entered: "1", "3", "0.5" (never "1.000"). */
const qtyText = (q: string | number) => String(Number(Number(q).toFixed(3)));

/**
 * Two labels on one line ("KOT No: 118" ... "Table: 6"), the second right-aligned. When both do not fit with a space
 * between them, the second goes on its own line, right-aligned: never truncated, never overlapping.
 */
function pair(left: string, right: string, width: number): string[] {
  const l = ascii(left);
  const r = ascii(right);
  if (!r) return wrap(l, width);
  if (!l) return [r.length >= width ? r.slice(0, width) : " ".repeat(width - r.length) + r];
  if (l.length + 1 + r.length <= width) return [l + " ".repeat(width - l.length - r.length) + r];
  return [...wrap(l, width), ...pair("", r, width)];
}

/** Word-wrap that never drops text: a word longer than the line is split across lines. */
function wrapAll(s: string, width: number): string[] {
  const out: string[] = [];
  let line = "";
  for (let w of ascii(s).trim().split(/\s+/).filter(Boolean)) {
    const candidate = line ? `${line} ${w}` : w;
    if (candidate.length <= width) {
      line = candidate;
      continue;
    }
    if (line) out.push(line);
    while (w.length > width) {
      out.push(w.slice(0, width));
      w = w.slice(width);
    }
    line = w;
  }
  if (line) out.push(line);
  return out.length ? out : [""];
}

/**
 * Bill item columns (Owner sample: ITEM / QTY / PRICE). PRICE is the price of one unit with its add-ons; AMOUNT is
 * the line's value, so the lines add up to the Subtotal the customer checks (and a GST bill shows each line's value).
 * Narrow rolls (under 40 columns) drop PRICE so the item name keeps a readable width.
 */
type ItemCols = { name: number; qty: number; price: number; amount: number; gap: number };
function itemCols(width: number, rows: Array<{ qty: string; price: string; amount: string }>): ItemCols {
  const qty = Math.max(3, ...rows.map((r) => r.qty.length));
  const amount = Math.max(6, ...rows.map((r) => r.amount.length));
  const price = Math.max(5, ...rows.map((r) => r.price.length));
  if (width >= 40) {
    // Two spaces between columns (as in the sample) while the name keeps 18 columns; else one.
    for (const gap of [2, 1]) {
      const name = width - (qty + price + amount + 3 * gap);
      if (name >= (gap === 2 ? 18 : 12)) return { name, qty, price, amount, gap };
    }
  }
  const gap = width - (qty + amount + 4) >= 14 ? 2 : 1;
  return { name: Math.max(8, width - (qty + amount + 2 * gap)), qty, price: 0, amount, gap };
}
function itemRow(c: ItemCols, name: string, qty: string, price: string, amount: string): string {
  const cells = [name.padEnd(c.name), qty.padStart(c.qty), ...(c.price ? [price.padStart(c.price)] : []), amount.padStart(c.amount)];
  return cells.join(" ".repeat(c.gap));
}

const CHANNEL_LABEL: Record<string, string> = { DINE_IN: "Dine-in", TAKEAWAY: "Takeaway", DELIVERY: "Delivery" };
const METHOD_LABEL: Record<string, string> = { CASH: "Cash", CARD: "Card", UPI: "UPI", WALLET: "Wallet", OTHER: "Other" };
const methodText = (m: string) => METHOD_LABEL[m] ?? m;
const channelText = (c: string) => CHANNEL_LABEL[c] ?? c.replace(/_/g, " ").toLowerCase().replace(/^\w/, (x) => x.toUpperCase());

/**
 * The customer bill / receipt in the Owner's format (2026-11-19):
 *
 *         SPICE GARDEN RESTAURANT
 *       12 MG Road, Chennai - 600002
 *            Ph: 98765 43210
 *   ----------------------------------------
 *   Bill No: 1042                  Table: 6
 *   Date: 11/08/2026         Time: 08:40 PM
 *   ----------------------------------------
 *   ITEM                QTY   PRICE  AMOUNT
 *   ----------------------------------------
 *   Paneer Butter Masala  1  220.00  220.00
 *   ...
 *   ----------------------------------------
 *   Subtotal                         505.00
 *   CGST (2.5%)                       12.63
 *   SGST (2.5%)                       12.63
 *   ----------------------------------------
 *   TOTAL                            530.26
 *   ----------------------------------------
 *         Thank you! Visit again.
 *
 * `template` (V6 increment 8) still chooses the optional lines and adds the restaurant's own header / footer text. On a
 * tax invoice the seller, address, GSTIN, invoice number, lines, tax lines and total are printed whatever it says.
 * Every line fits `width` columns; nothing is cut off.
 */
export function receiptDoc(bill: Bill, width: number, opts: { reprint?: boolean; at: Stamp; template?: ReceiptTemplateConfig }): Doc {
  const t = opts.template ?? DEFAULT_RECEIPT_TEMPLATE;
  const rule = { text: "-".repeat(width) };
  const userLines = (lines: string[]) => lines.map(stripControl).filter(Boolean).flatMap((l) => centered(l, width));
  const text = (lines: string[], style: { bold?: boolean; center?: boolean } = {}) => lines.map((l) => ({ text: l, ...style }));
  const registered = Boolean(bill.invoice && bill.invoice.supplyType !== "UNREGISTERED");
  // The name exactly as registered (a GST bill carries the legal name as recorded); type it in capitals to print capitals.
  const name = ascii(bill.restaurant.name);
  const outlet = bill.restaurant.outletName && bill.restaurant.outletName.trim().toLowerCase() !== bill.restaurant.name.trim().toLowerCase() ? bill.restaurant.outletName : null;
  const place = t.showTable ? (bill.table ? `Table: ${bill.table}` : channelText(bill.channel)) : "";

  const doc: Doc = [
    ...centered(name, width).map((l) => ({ ...l, bold: true })),
    ...(outlet ? centered(outlet, width) : []),
    ...userLines(t.headerLines),
    ...(bill.restaurant.address && (t.showAddress || bill.invoice) ? centered(bill.restaurant.address, width) : []),
    ...(bill.restaurant.phone && t.showPhone ? centered(`Ph: ${bill.restaurant.phone}`, width) : []),
    ...(bill.invoice?.sellerGstin ? centered(`GSTIN: ${bill.invoice.sellerGstin}`, width) : []),
    rule,
    ...(registered ? [{ text: "TAX INVOICE", bold: true, center: true }] : []),
    ...(bill.token && t.showToken ? [{ text: `TOKEN ${ascii(bill.token)}`, bold: true, center: true }] : []),
    ...text(pair(`Bill No: ${bill.billNo}`, place, width), { bold: true }),
    ...(bill.invoice ? text(pair(`Invoice No: ${bill.invoice.number}`, "", width)) : []),
    ...text(pair(`Date: ${opts.at.date}`, `Time: ${opts.at.time}`, width)),
    ...(opts.reprint ? [{ text: "*** REPRINT ***", center: true, bold: true }] : []),
    rule,
  ];

  // Item table.
  const rows = bill.lines.map((l) => {
    const perUnit = Number(l.unitPrice) + l.modifiers.reduce((a, m) => a + Number(m.priceDelta), 0);
    return { line: l, qty: qtyText(l.qty), price: amt(perUnit), amount: amt(l.lineTotal) };
  });
  const c = itemCols(width, rows);
  doc.push({ text: itemRow(c, "ITEM", "QTY", "PRICE", "AMOUNT"), bold: true }, rule);
  for (const r of rows) {
    // A name in a script the printer's font cannot print (e.g. Devanagari) would leave a price with no item: say so.
    const names = wrapAll(ascii(r.line.name).trim() ? r.line.name : "(name not printable)", c.name);
    doc.push({ text: itemRow(c, names[0], r.qty, r.price, r.amount) });
    for (const more of names.slice(1)) doc.push({ text: more });
    if (t.showModifiers) for (const m of r.line.modifiers) for (const x of wrap(`  + ${m.name}`, width)) doc.push({ text: x });
    if (Number(r.line.discount) > 0) doc.push(...text(pair("  Item discount", `-${amt(r.line.discount)}`, width)));
    if (r.line.notes && t.showNotes) for (const x of wrap(`  Note: ${r.line.notes}`, width)) doc.push({ text: x });
  }
  doc.push(rule, ...amountLines("Subtotal", amt(bill.subtotal), width));
  if (Number(bill.discount) > 0) doc.push(...amountLines("Discount", `-${amt(bill.discount)}`, width));
  // As on the screen bill (BillView): a GST-registered outlet's invoice prints its own frozen split (CGST + SGST, the
  // odd paisa on SGST, or IGST); an unpaid bill or an outlet without a GSTIN prints the tax per rate, not as GST.
  if (registered) {
    for (const l of bill.invoice!.lines) {
      if (Number(l.ratePct) === 0) continue;
      if (Number(l.igst) > 0) doc.push(...amountLines(`IGST (${Number(l.ratePct)}%)`, amt(l.igst), width));
      else doc.push(...amountLines(`CGST (${Number(l.ratePct) / 2}%)`, amt(l.cgst), width), ...amountLines(`SGST (${Number(l.ratePct) / 2}%)`, amt(l.sgst), width));
    }
  } else {
    for (const x of bill.taxes) doc.push(...amountLines(`Tax (${Number(x.ratePct)}%)`, amt(x.amount), width));
  }
  doc.push(rule, ...amountLines("TOTAL", amt(bill.total), width).map((l) => ({ ...l, bold: true })), rule);
  const paid = t.paymentLines ? bill.payments.filter((p) => p.status === "SUCCESS" || p.status === "PARTIAL" || p.status === "REFUNDED") : [];
  for (const p of paid) doc.push(...amountLines(`Paid ${methodText(p.method)}${p.share ? ` (${p.share})` : ""}`, amt(p.amount), width));
  if (Number(bill.refunded) > 0) doc.push(...amountLines("Refunded", `-${amt(bill.refunded)}`, width));
  if (Number(bill.balanceDue) > 0) doc.push(...amountLines("Balance due", amt(bill.balanceDue), width).map((l) => ({ ...l, bold: true })));
  if (paid.length || Number(bill.refunded) > 0 || Number(bill.balanceDue) > 0) doc.push(rule);
  const footer = userLines(t.footerLines);
  if (footer.length) doc.push(...footer);
  return doc;
}

/**
 * One payment towards a bill (services/bill.ts PaymentAck): never titled as a bill, receipt or invoice, and it says the
 * bill is not settled while anything is still due.
 */
export function paymentAckDoc(ack: PaymentAck, width: number, opts: { reprint?: boolean; timeLabel: string }): Doc {
  const rule = "-".repeat(width);
  const p = ack.payment;
  const doc: Doc = [
    ...bigLines(ack.restaurant.name, width, { bold: true, center: true }),
    ...centered(ack.restaurant.outletName, width),
    { text: rule },
    { text: "PAYMENT ACKNOWLEDGMENT", bold: true, center: true },
    { text: "Not a tax invoice", center: true },
    ...(ack.token ? [{ text: `Token ${ack.token}`, bold: true }] : []),
    { text: pad(`Order #${ack.orderRef}`, opts.timeLabel, width) },
    ...(ack.table ? [{ text: `Table ${ack.table}` }] : []),
    ...(opts.reprint ? [{ text: "*** REPRINT ***", center: true, bold: true }] : []),
    { text: rule },
    ...(p.share ? [{ text: p.share, bold: true }] : []),
    { text: pad(`Received ${p.method}`, rs(p.amount), width), bold: true },
    ...(p.tendered ? [{ text: pad("Cash handed over", rs(p.tendered), width) }] : []),
    ...(p.change ? [{ text: pad("Change returned", rs(p.change), width) }] : []),
    ...(p.status === "REFUNDED" || p.status === "PARTIAL" ? [{ text: p.status === "REFUNDED" ? "This payment was refunded" : "This payment was partly refunded" }] : []),
    { text: rule },
    { text: pad("Bill total", rs(ack.billTotal), width) },
    { text: pad("Paid so far", rs(ack.paid), width) },
    ...(Number(ack.refunded) > 0 ? [{ text: pad("Refunded", `-${rs(ack.refunded)}`, width) }] : []),
    { text: pad("Balance due", rs(ack.balanceDue), width), bold: true },
    { text: rule },
  ];
  if (ack.settled) doc.push(...wrap(ack.invoiceNumber ? `Bill paid in full. Invoice ${ack.invoiceNumber} is on the receipt.` : "Bill paid in full.", width).map((text) => ({ text, center: true })));
  else doc.push({ text: "PART PAYMENT - BILL NOT SETTLED", bold: true, center: true });
  doc.push({ text: "" }, { text: "Thank you!", center: true });
  return doc;
}

/**
 * Kitchen ticket text: like ascii(), but a character the printer cannot print becomes "?" instead of vanishing, so a
 * dish named in Telugu or Devanagari still shows that something is there (V6 3b, KOT-D5). Accents fold to their base
 * letter ("é" -> "e"). Receipts and bills keep ascii(): their output is unchanged.
 */
export function kotText(s: string): string {
  return s
    .replace(/₹/g, "Rs.")
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .replace(/[^\x20-\x7e\n]+/g, "?");
}

/** Word-wrap with a hanging indent: "12 x Paneer Butter" / "     Masala" (the quantity column stays clear). */
const hanging = (lead: string, text: string, cols: number) => {
  const indent = lead.length <= cols - 6 ? " ".repeat(lead.length) : "";
  const room = cols - indent.length;
  const words = kotText(text).trim().split(/\s+/).filter(Boolean);
  const out: string[] = [];
  const head = lead.trimEnd();
  let line = head;
  for (const w of words) {
    const candidate = line ? `${line} ${w}` : indent + w;
    if (candidate.length <= cols) {
      line = candidate;
      continue;
    }
    // The quantity never stands alone: a first word too long for the first line is split across it.
    let rest = w;
    if (line === head) {
      const take = Math.max(1, cols - head.length - 1);
      out.push(`${head} ${rest.slice(0, take)}`);
      rest = rest.slice(take);
    } else if (line.trim()) out.push(line);
    // A word longer than the room is split, never cut off.
    while (rest && indent.length + rest.length > cols) {
      out.push(indent + rest.slice(0, room));
      rest = rest.slice(room);
    }
    line = rest ? indent + rest : "";
  }
  if (line.trim()) out.push(line);
  return out;
};

/**
 * A kitchen-ticket item with its quantity on BOTH sides of the first line (Coders' Cafe, 2026-11-18: on the TM-T88V the
 * left edge was cut and "3 x Crunchy Chicken" printed as "x Crunchy Chicken"):
 *   "3(X) Crunchy     3(X)"
 *   "     Chicken (3 Pc)"
 * `lead` starts the first line ("3(X) ", or "VOID 3(X) "); `tag` ends it, right-aligned ("3(X)"). The name wraps
 * under itself and never runs into the right-hand quantity; a word longer than the room is split, never cut off.
 * A word is never split on the first line when it fits whole on the next one: the first line then carries only the two
 * quantities. Falls back to the plain hanging layout only when the two quantities alone do not fit on one line.
 */
export function qtyLines(lead: string, tag: string, name: string, cols: number): string[] {
  if (lead.trimEnd().length + 1 + tag.length > cols) return hanging(lead, name, cols);
  const firstRoom = Math.max(0, cols - lead.length - 1 - tag.length);
  const words = kotText(name).trim().split(/\s+/).filter(Boolean);
  const indent = " ".repeat(lead.length <= cols - 6 ? lead.length : 0);
  const room = cols - indent.length;
  // First line: as many whole words as fit beside both quantities. A first word that does not fit there moves to the
  // next line whole, unless it is too long for any line (then it is split, never cut off).
  let first = "";
  while (words.length) {
    const w = words[0];
    const candidate = first ? `${first} ${w}` : w;
    if (candidate.length <= firstRoom) {
      first = candidate;
      words.shift();
      continue;
    }
    if (!first && w.length > room && firstRoom > 0) {
      first = w.slice(0, firstRoom);
      words[0] = w.slice(firstRoom);
    }
    break;
  }
  const out = [(lead + first).padEnd(cols - tag.length) + tag];
  // Following lines: the rest of the name, indented under it, using the full width.
  let line = "";
  for (let w of words) {
    const candidate = line ? `${line} ${w}` : w;
    if (candidate.length <= room) {
      line = candidate;
      continue;
    }
    if (line) out.push(indent + line);
    while (w.length > room) {
      out.push(indent + w.slice(0, room));
      w = w.slice(room);
    }
    line = w;
  }
  if (line) out.push(indent + line);
  return out;
}

/** One printed line of a kitchen ticket: identical preparations already grouped (domain/kotPrint.ts groupKotLines). */
export type KotLine = { name: string; qty: string | number; modifiers: string[]; notes: string | null };

export type KotData = {
  number: number;
  token?: string | null;
  station: string | null;
  table: string | null;
  channel: string;
  orderRef: string;
  /** When the ticket was sent, as printed: "08:22 PM" (outlet time). */
  createdAt: string;
  /** Who entered the order (the waiter / cashier), or null (guest QR, aggregator). */
  waiter?: string | null;
  /** A note for the whole order ("No onion in Paneer dish"), printed at the foot of the ticket. */
  orderNote?: string | null;
  /** The send this ticket belongs to (1 = new order); null / missing = not known. */
  round?: number | null;
  /** The order's earlier tickets at this station (an add-on ticket names them). */
  earlierKots?: number[];
  items: KotLine[];
};

/** "x3" at the end of an item's first line (Owner format); decimals as entered ("x0.5"). */
const qtyTag = (qty: string | number) => `x${qtyText(qty)}`;

/** "KITCHEN ORDER", "BAR ORDER", ... from the station the ticket was sent to. */
const ticketTitle = (station: string | null) => `${kotText(station?.trim() || "KITCHEN").toUpperCase()} ORDER`;

/**
 * Where the order goes: "Table: 6" (with its token, if any); without a table, the token AND the channel
 * ("Token: 12  Takeaway"), so the kitchen always knows a parcel from a plate.
 */
const kotPlace = (kot: KotData) =>
  [kot.table ? `Table: ${kotText(kot.table)}` : "", kot.token ? `Token: ${kotText(kot.token)}` : "", kot.table ? "" : channelText(kot.channel)].filter(Boolean).join("  ");

/** The waiter as the kitchen calls them: the first name ("Raj"), at most 16 characters. */
const waiterName = (name: string) => kotText(name).trim().split(/\s+/)[0].slice(0, 16);

/** Header shared by the ticket and its VOID slip (Owner format): title, rule, KOT No / Table, Time / Waiter. */
function kotHeader(kot: KotData, width: number, timeLabel = "Time"): Doc {
  const bold = (lines: string[]) => lines.map((text) => ({ text, bold: true }));
  return [
    ...centered(ticketTitle(kot.station), width).map((l) => ({ ...l, bold: true })),
    { text: "-".repeat(width), bold: true },
    ...bold(pair(`KOT No: ${kot.number}`, kotPlace(kot), width)),
    ...bold(pair(`${timeLabel}: ${kot.createdAt}`, kot.waiter ? `Waiter: ${waiterName(kot.waiter)}` : "", width)),
  ];
}

/** An item's lines: the name (wrapped, never cut off) with its quantity ending the first line, then add-ons and notes. */
function kotItemLines(it: KotLine, width: number, itemCols: number, big: boolean, lead = ""): Doc {
  const out: Doc = qtyLines(lead, qtyTag(it.qty), it.name, itemCols).map((text) => ({ text, bold: true, ...(big ? { big: true } : {}) }));
  for (const m of it.modifiers) for (const text of wrap(`  + ${kotText(m)}`, width)) out.push({ text, bold: true });
  if (it.notes) for (const text of wrap(`  Note: ${kotText(it.notes)}`, width)) out.push({ text, bold: true });
  return out;
}

/**
 * The kitchen ticket in the Owner's format (2026-11-19):
 *
 *               KITCHEN ORDER
 *   ----------------------------------------
 *   KOT No: 118                    Table: 6
 *   Time: 08:22 PM              Waiter: Raj
 *   ----------------------------------------
 *   Paneer Butter Masala                 x1
 *   Butter Naan                          x3
 *   ----------------------------------------
 *   Note: No onion in Paneer dish
 *   ----------------------------------------
 *
 * Every line is bold (a normal-weight line prints grey on a worn kitchen printer). The quantity ends the item's first
 * line, so it survives even if the left edge of the paper is lost; long names wrap under themselves and never run into
 * it. An add-on round says so and names the earlier tickets. `doubleSize` (the printer's "Large print" option, off by
 * default) prints the item lines double size when the roll leaves a readable width (80 mm: 21 columns).
 */
export function kotDoc(kot: KotData, width: number, opts: { reprint?: boolean; reprintedAt?: string; doubleSize?: boolean }): Doc {
  const rule = { text: "-".repeat(width), bold: true };
  const itemsBig = opts.doubleSize === true && Math.floor(width / 2) >= 20;
  const itemCols = itemsBig ? Math.floor(width / 2) : width;
  const round = kot.round && kot.round > 0 ? kot.round : null;
  const doc: Doc = [
    ...(opts.reprint ? [{ text: "*** REPRINT ***", center: true, bold: true }, ...(opts.reprintedAt ? [{ text: `Reprinted ${opts.reprintedAt}`, center: true, bold: true }] : [])] : []),
    ...kotHeader(kot, width),
    ...(round && round > 1
      ? wrap(`ADD-ON (round ${round})${kot.earlierKots?.length ? ` - earlier KOT ${kot.earlierKots.join(", ")}` : ""}`, width).map((text) => ({ text, bold: true }))
      : []),
    rule,
  ];
  for (const it of kot.items) doc.push(...kotItemLines(it, width, itemCols, itemsBig));
  doc.push(rule);
  if (kot.orderNote?.trim()) {
    for (const text of wrap(`Note: ${kotText(kot.orderNote)}`, width)) doc.push({ text, bold: true });
    doc.push(rule);
  }
  return doc;
}

/**
 * The VOID slip for a ticket that was cancelled after it reached the kitchen printer (V6 3b, KOT-D3): the same header,
 * the voided lines with their quantities, and "DO NOT PREPARE". Printed once per printer (printing.ts printKotVoids).
 */
export function kotVoidDoc(kot: KotData, width: number, opts: { cancelledAt: string; doubleSize?: boolean }): Doc {
  const rule = { text: "-".repeat(width), bold: true };
  const itemsBig = opts.doubleSize === true && Math.floor(width / 2) >= 20;
  const itemCols = itemsBig ? Math.floor(width / 2) : width;
  const doc: Doc = [
    { text: "*** VOID ***", bold: true, center: true },
    ...kotHeader(kot, width, "Sent"),
    { text: `Cancelled: ${opts.cancelledAt}`, bold: true },
    rule,
  ];
  for (const it of kot.items) doc.push(...kotItemLines({ ...it, notes: null }, width, itemCols, itemsBig, "VOID "));
  doc.push(rule, { text: "DO NOT PREPARE", bold: true, center: true }, rule);
  return doc;
}

/**
 * The printer test page, laid out for the printer's own width (V6 3c): a long printer name and the closing sentence
 * wrap instead of running off a 58 mm roll; the digit ruler is exactly one line, so a cut-off ruler shows a width
 * configured wider than the paper.
 */
export function testDoc(printerName: string, width: number, at: string): Doc {
  return [
    ...centered("RESTORA printer test", width).map((l) => ({ ...l, bold: true })),
    ...centered(printerName, width),
    ...centered(at, width),
    { text: "-".repeat(width) },
    { text: "0123456789".repeat(Math.ceil(width / 10)).slice(0, width) },
    ...centered(`${width} characters per line`, width),
    ...centered("If you can read this, printing works.", width),
  ];
}
