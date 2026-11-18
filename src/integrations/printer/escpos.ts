/**
 * ESC/POS rendering (pure functions — no I/O). Produces the printer byte stream
 * for receipts, kitchen tickets, test pages and the cash-drawer kick from the
 * same Bill / KOT data the screens use, so a paper receipt never differs from
 * the on-screen bill. Text is reduced to printable ASCII (₹ → "Rs.") because
 * thermal printers' default code page has no rupee sign.
 */
import type { Bill, PaymentAck } from "@/server/services/bill";
import { DEFAULT_RECEIPT_TEMPLATE, stripControl, type ReceiptTemplateConfig } from "@/domain/receiptTemplate";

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

/**
 * The customer receipt / bill. `template` (V6 increment 8; docs/v6/RECEIPT_TEMPLATE_SPECIFICATION.md) chooses the
 * optional lines and adds the restaurant's own header / footer text; without one (or with the default) the output is
 * byte-identical to the receipt before templates existed. A template never changes an amount, and on a tax invoice the
 * seller, address, GSTIN, invoice number, lines, tax lines and total are printed whatever it says.
 */
export function receiptDoc(bill: Bill, width: number, opts: { reprint?: boolean; timeLabel: string; template?: ReceiptTemplateConfig }): Doc {
  const t = opts.template ?? DEFAULT_RECEIPT_TEMPLATE;
  const rule = "-".repeat(width);
  const userLines = (lines: string[]) => lines.map(stripControl).filter(Boolean).flatMap((l) => centered(l, width));
  const doc: Doc = [
    ...bigLines(bill.restaurant.name, width, { bold: true, center: true }),
    ...centered(bill.restaurant.outletName, width),
    ...userLines(t.headerLines),
    ...(bill.restaurant.address && (t.showAddress || bill.invoice) ? wrap(bill.restaurant.address, width).map((t) => ({ text: t, center: true })) : []),
    ...(bill.restaurant.phone && t.showPhone ? [{ text: `Ph ${bill.restaurant.phone}`, center: true }] : []),
    ...(bill.invoice?.sellerGstin ? [{ text: `GSTIN ${bill.invoice.sellerGstin}`, center: true }] : []),
    { text: rule },
    ...(bill.token && t.showToken ? bigLines(`TOKEN ${bill.token}`, width, { bold: true, center: true }) : []),
    { text: pad(bill.kind === "RECEIPT" ? "RECEIPT" : "BILL", bill.billNo, width), bold: true },
    ...(bill.invoice ? [{ text: pad("Invoice", bill.invoice.number, width) }] : []),
    { text: t.showTable ? pad(bill.table ? `Table ${bill.table}` : bill.channel, opts.timeLabel, width) : pad("", opts.timeLabel, width) },
    ...(opts.reprint ? [{ text: "*** REPRINT ***", center: true, bold: true }] : []),
    { text: rule },
  ];
  for (const l of bill.lines) {
    doc.push(...amountLines(`${Number(l.qty)} x ${l.name}`, rs(l.lineTotal), width));
    if (t.showModifiers) for (const m of l.modifiers) for (const x of wrap(`   + ${m.name}`, width)) doc.push({ text: x });
    if (l.notes && t.showNotes) for (const x of wrap(`   "${l.notes}"`, width)) doc.push({ text: x });
  }
  doc.push({ text: rule }, { text: pad("Subtotal", rs(bill.subtotal), width) });
  if (Number(bill.discount) > 0) doc.push({ text: pad("Discount", `-${rs(bill.discount)}`, width) });
  // As on the screen bill (BillView): a GST-registered outlet's invoice prints its own frozen split (CGST + SGST, the
  // odd paisa on SGST, or IGST); an unpaid bill or an outlet without a GSTIN prints the tax per rate, not as GST.
  if (bill.invoice && bill.invoice.supplyType !== "UNREGISTERED") {
    for (const l of bill.invoice.lines) {
      if (Number(l.ratePct) === 0) continue;
      if (Number(l.igst) > 0) doc.push({ text: pad(`IGST ${Number(l.ratePct)}%`, rs(l.igst), width) });
      else doc.push({ text: pad(`CGST ${Number(l.ratePct) / 2}%`, rs(l.cgst), width) }, { text: pad(`SGST ${Number(l.ratePct) / 2}%`, rs(l.sgst), width) });
    }
  } else {
    for (const t of bill.taxes) doc.push({ text: pad(`Tax ${Number(t.ratePct)}%`, rs(t.amount), width) });
  }
  doc.push({ text: pad("TOTAL", rs(bill.total), width), bold: true, big: false }, { text: rule });
  if (t.paymentLines) for (const p of bill.payments.filter((p) => p.status === "SUCCESS" || p.status === "PARTIAL" || p.status === "REFUNDED")) doc.push({ text: pad(`Paid ${p.method}${p.share ? ` ${p.share}` : ""}`, rs(p.amount), width) });
  if (Number(bill.refunded) > 0) doc.push({ text: pad("Refunded", `-${rs(bill.refunded)}`, width) });
  if (Number(bill.balanceDue) > 0) doc.push({ text: pad("Balance due", rs(bill.balanceDue), width), bold: true });
  const footer = userLines(t.footerLines);
  if (footer.length) doc.push({ text: "" }, ...footer);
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

/** The quantity as printed on a kitchen ticket: "3(X)" (decimals as they are: "0.5(X)"). */
const qtyTag = (qty: string | number) => `${String(qty)}(X)`;

/** One printed line of a kitchen ticket: identical preparations already grouped (domain/kotPrint.ts groupKotLines). */
export type KotLine = { name: string; qty: string | number; modifiers: string[]; notes: string | null };

export type KotData = {
  number: number;
  token?: string | null;
  station: string | null;
  table: string | null;
  channel: string;
  orderRef: string;
  createdAt: string;
  /** The send this ticket belongs to (1 = new order); null / missing = not known. */
  round?: number | null;
  /** The order's earlier tickets at this station (an add-on ticket names them). */
  earlierKots?: number[];
  items: KotLine[];
};

const channelLabel = (c: string) => c.replace(/_/g, " ").toUpperCase();

/** Emphasised lines: double size (half the columns) when the printer prints double size, else normal size, bold. */
const emphasis = (s: string, width: number, big: boolean, style: { bold?: boolean; center?: boolean } = {}) =>
  big ? bigLines(s, width, style) : wrap(s, width).map((text) => ({ text, ...style }));

/** Header shared by the ticket and its VOID slip: token, table / channel (emphasised), ticket and order reference. */
function kotHeader(kot: KotData, width: number, big = true): Doc {
  return [
    ...(kot.token ? emphasis(`TOKEN ${kotText(kot.token)}`, width, big, { bold: true, center: true }) : []),
    ...emphasis(kot.table ? `Table ${kotText(kot.table)}` : channelLabel(kot.channel), width, big, { bold: true, center: true }),
    { text: pad(`KOT ${kot.number}`, `#${kot.orderRef}`, width), bold: true },
    ...wrap(kotText(kot.station ?? "KITCHEN"), width).map((text) => ({ text, bold: true, center: true })),
  ];
}

/**
 * The kitchen ticket (V6 3b; docs/v6/KOT_PRINTING_INTELLIGENCE_SPECIFICATION.md §6). Every line fits `width` columns,
 * double-size lines fit `width / 2`; nothing is cut off. Item lines are double size and bold with the quantity first
 * ("5 x Paneer Butter Masala", wrapped under the name); modifiers and notes are indented under their item; a rule
 * separates items; the footer counts lines and quantity so the pass can cross-check.
 */
export function kotDoc(kot: KotData, width: number, opts: { reprint?: boolean; reprintedAt?: string; doubleSize?: boolean }): Doc {
  const rule = "=".repeat(width);
  const thin = "-".repeat(width);
  // V6 3c: the printer's profile decides double size (Printer.kotDoubleSize, default on); off, item lines use the full width.
  const big = opts.doubleSize !== false;
  // Item lines are double size only when that leaves room for both quantities and a readable name (an 80 mm roll:
  // 21 columns); on a 58 mm roll (16 double-size columns) they print at normal size, bold.
  const itemsBig = big && Math.floor(width / 2) >= 20;
  const itemCols = itemsBig ? Math.floor(width / 2) : width;
  const round = kot.round && kot.round > 0 ? kot.round : null;
  const doc: Doc = [
    ...(opts.reprint ? [{ text: "*** REPRINT ***", center: true, bold: true, big: big && width >= 30 }, ...(opts.reprintedAt ? [{ text: `Reprinted ${opts.reprintedAt}`, center: true, bold: true }] : [])] : []),
    ...kotHeader(kot, width, big),
    ...(round ? [{ text: round === 1 ? "NEW ORDER" : `ADD-ON: ROUND ${round}`, bold: true, center: true }] : []),
    ...(round && round > 1 && kot.earlierKots?.length ? wrap(`Earlier KOT: ${kot.earlierKots.join(", ")}`, width).map((text) => ({ text, center: true, bold: true })) : []),
    // Every kitchen-ticket line is bold: a normal-weight line prints grey on a worn or low-density kitchen printer.
    { text: `Sent ${kot.createdAt}`, bold: true },
    { text: rule, bold: true },
  ];
  let qtyTotal = 0;
  kot.items.forEach((it, i) => {
    if (i > 0) doc.push({ text: thin, bold: true });
    const q = String(it.qty);
    qtyTotal += Number(q);
    for (const text of qtyLines(`${qtyTag(q)} `, qtyTag(q), it.name, itemCols)) doc.push({ text, bold: true, ...(itemsBig ? { big: true } : {}) });
    for (const m of it.modifiers) for (const text of wrap(`    + ${kotText(m)}`, width)) doc.push({ text, bold: true });
    if (it.notes) for (const text of wrap(`    NOTE: ${kotText(it.notes)}`, width)) doc.push({ text, bold: true });
  });
  doc.push({ text: rule, bold: true });
  doc.push({ text: pad(`Items: ${kot.items.length}`, `Qty: ${Number(qtyTotal.toFixed(4))}`, width), bold: true });
  return doc;
}

/**
 * The VOID slip for a ticket that was cancelled after it reached the kitchen printer (V6 3b, KOT-D3): the same header,
 * the voided lines with their quantities, and "DO NOT PREPARE". Printed once per printer (printing.ts printKotVoids).
 */
export function kotVoidDoc(kot: KotData, width: number, opts: { cancelledAt: string; doubleSize?: boolean }): Doc {
  const rule = "=".repeat(width);
  const big = opts.doubleSize !== false;
  const itemsBig = big && Math.floor(width / 2) >= 20;
  const itemCols = itemsBig ? Math.floor(width / 2) : width;
  const doc: Doc = [
    ...emphasis("*** VOID ***", width, big, { bold: true, center: true }),
    ...kotHeader(kot, width, big),
    { text: `Cancelled ${opts.cancelledAt}`, bold: true },
    { text: `Ticket sent ${kot.createdAt}`, bold: true },
    { text: rule, bold: true },
  ];
  for (const it of kot.items) {
    for (const text of qtyLines(`VOID ${qtyTag(it.qty)} `, qtyTag(it.qty), it.name, itemCols)) doc.push({ text, bold: true, ...(itemsBig ? { big: true } : {}) });
    for (const m of it.modifiers) for (const text of wrap(`    + ${kotText(m)}`, width)) doc.push({ text, bold: true });
  }
  doc.push({ text: rule, bold: true });
  doc.push(...emphasis("DO NOT PREPARE", width, big, { bold: true, center: true }));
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
