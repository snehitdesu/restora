/**
 * ESC/POS rendering (pure functions — no I/O). Produces the printer byte stream
 * for receipts, kitchen tickets, test pages and the cash-drawer kick from the
 * same Bill / KOT data the screens use, so a paper receipt never differs from
 * the on-screen bill. Text is reduced to printable ASCII (₹ → "Rs.") because
 * thermal printers' default code page has no rupee sign.
 */
import type { Bill, PaymentAck } from "@/server/services/bill";
import { DEFAULT_RECEIPT_TEMPLATE, stripControl, whatsAppJoinLink, type ReceiptTemplateConfig } from "@/domain/receiptTemplate";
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
  /** GS B n — white text on a black band (reverse printing), for the ticket banner and the TOKEN box. */
  invertOn: [0x1d, 0x42, 0x01],
  invertOff: [0x1d, 0x42, 0x00],
} as const;

/**
 * GS ( k — a QR code printed by the printer itself (model 2, error correction M, 6-dot modules: about 25 mm on an
 * 80 mm Epson for a UPI payment link). Supported by the TM-T88V and other ESC/POS printers made in the last decade.
 */
export function qrBytes(data: string, moduleDots = 6): number[] {
  const payload = Buffer.from(ascii(data), "ascii");
  const len = payload.length + 3;
  return [
    0x1d, 0x28, 0x6b, 0x04, 0x00, 0x31, 0x41, 0x32, 0x00, // model 2
    0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x43, Math.max(1, Math.min(16, moduleDots)), // module size
    0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x45, 0x31, // error correction M
    0x1d, 0x28, 0x6b, len & 0xff, (len >> 8) & 0xff, 0x31, 0x50, 0x30, ...payload, // store
    0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x51, 0x30, // print
  ];
}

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

/**
 * A document is a list of text lines with optional styling; `bytes()` turns it into ESC/POS and html.ts into the page a
 * Windows printer prints. `invert`: white on black (the ticket banner, the TOKEN box). `qr`: a QR code of that text (the
 * UPI "Scan to pay" link), printed by the printer itself on ESC/POS and drawn as an image on a Windows page.
 */
export type DocLine = { text?: string; bold?: boolean; center?: boolean; big?: boolean; invert?: boolean; qr?: string; raw?: readonly number[] };
export type Doc = DocLine[];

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
    if (l.qr) {
      out.push(...ESC.center, ...qrBytes(l.qr), 0x0a);
      continue;
    }
    out.push(...(l.center ? ESC.center : ESC.left), ...(l.bold ? ESC.boldOn : ESC.boldOff), ...(l.big ? ESC.doubleOn : ESC.doubleOff), ...(l.invert ? ESC.invertOn : ESC.invertOff));
    out.push(...Buffer.from(ascii(l.text ?? "") + "\n", "ascii"));
  }
  out.push(...ESC.boldOff, ...ESC.doubleOff, ...ESC.invertOff, ...ESC.left);
  if (opts.doubleStrike) out.push(...ESC.doubleStrikeOff);
  if (opts.kickDrawer) out.push(...ESC.drawerKick);
  if (opts.cut !== false) out.push(...ESC.feed3, ...ESC.cut);
  return Buffer.from(out);
}

/** Human-readable text of a document (stored on the PrintJob; shown for simulated prints). */
export function plain(doc: Doc): string {
  return doc.filter((l) => !l.raw).map((l) => (l.qr ? "[QR code]" : ascii(l.text ?? ""))).join("\n");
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

/** A white-on-black band across the whole line, text centred in it (the ticket banner: "DINE-IN | TABLE 04"). */
function band(s: string, width: number): Doc {
  return wrap(s, width).map((t) => {
    const a = ascii(t).trim();
    const left = Math.max(0, Math.floor((width - a.length) / 2));
    return { text: " ".repeat(left) + a + " ".repeat(Math.max(0, width - a.length - left)), bold: true, invert: true };
  });
}

/** "TOKEN #108" (a numeric token) or "TOKEN T17" (a token with its prefix): big, white on black, centred. */
function tokenBox(token: string, width: number): Doc {
  const label = /^\d+$/.test(token) ? `TOKEN #${token}` : `TOKEN ${token}`;
  const half = Math.floor(width / 2);
  if (label.length + 2 <= half) return [{ text: ` ${label} `, big: true, bold: true, center: true, invert: true }];
  return wrap(label, width).map((text) => ({ text: ` ${text.trim()} `, bold: true, center: true, invert: true }));
}

/** UPI "Scan to pay" link (NPCI intent): payee, name, exact amount, rupees, and the bill number as the note. */
export function upiPayLink(vpa: string, payee: string, amount: string, note: string): string {
  const q = (s: string) => encodeURIComponent(ascii(s).trim()).slice(0, 80);
  return `upi://pay?pa=${encodeURIComponent(vpa.trim())}&pn=${q(payee)}&am=${Number(amount).toFixed(2)}&cu=INR&tn=${q(note)}`;
}

const PAYMENT_STATUS_TEXT: Record<string, string> = { PAID: "PAID", PARTIALLY_PAID: "PART PAID", PARTIALLY_REFUNDED: "PAID, PART REFUNDED", REFUNDED: "REFUNDED", UNPAID: "UNPAID", CANCELLED: "CANCELLED" };

/** "Discount (10%)" when the discount is a round share of the subtotal, else "Discount". */
function discountLabel(discount: string, subtotal: string): string {
  const s = Number(subtotal);
  if (!(s > 0)) return "Discount";
  const pct = (Number(discount) / s) * 100;
  const r = Math.round(pct * 10) / 10;
  return Math.abs(pct - r) < 0.005 ? `Discount (${r}%)` : "Discount";
}

/**
 * The customer bill in the Owner's sample format (2026-11-22). Two documents from one bill:
 *
 *   PROFORMA BILL (something still due)          TAX INVOICE / RECEIPT (paid)
 *        PROFORMA BILL                                SPICE ROUTE KITCHEN
 *     SPICE ROUTE KITCHEN                             [ TOKEN #108 ]   (white on black)
 *     GSTIN: ...  FSSAI: ...                          GSTIN: ...  FSSAI: ...
 *   ------------------------------                    TAX INVOICE
 *   Bill No: 1042        Table: T-04                Bill No / Invoice No / Date / Server
 *   Date / Time / Server                            items, Subtotal, Discount, CGST, SGST
 *   ITEM        QTY   RATE  AMOUNT                    NET PAID            813.00  (large)
 *   ...                                             - - - - - - - - - - - - - - -
 *   Subtotal / Discount (10%) / CGST / SGST          PAYMENT DETAILS:
 *   GRAND TOTAL         813.00  (large)              Mode: UPI | Txn Ref: 6323...
 *   [UPI QR]  SCAN TO PAY                            Status: PAID
 *
 * Everything prints bold. `template` (V6 increment 8) still chooses the optional lines and adds the restaurant's own
 * header / footer text; on a tax invoice the seller, address, GSTIN, invoice number, lines, tax lines and total print
 * whatever it says. The QR prints only when the outlet has a UPI id and an amount is due. Every line fits `width`
 * columns; nothing is cut off.
 */
/** The band a practice bill or ticket carries at its top and bottom (training outlet, owner decision 2026-11-30). */
export const TRAINING_BAND = "TRAINING - NOT A REAL BILL";
const trainingBand = (width: number): Doc => [{ text: "*".repeat(width), bold: true }, ...wrap(TRAINING_BAND, width).map((text) => ({ text, bold: true, center: true })), { text: "*".repeat(width), bold: true }];

export function receiptDoc(bill: Bill, width: number, opts: { reprint?: boolean; at: Stamp; template?: ReceiptTemplateConfig }): Doc {
  const doc = receiptBody(bill, width, opts);
  return bill.restaurant.training ? [...trainingBand(width), ...doc, ...trainingBand(width)] : doc;
}

function receiptBody(bill: Bill, width: number, opts: { reprint?: boolean; at: Stamp; template?: ReceiptTemplateConfig }): Doc {
  const t = opts.template ?? DEFAULT_RECEIPT_TEMPLATE;
  const rule = { text: "-".repeat(width), bold: true };
  const B = (lines: string[], style: { center?: boolean } = {}) => lines.map((l) => ({ text: l, bold: true, ...style }));
  const userLines = (lines: string[]) => lines.map(stripControl).filter(Boolean).flatMap((l) => B(wrap(l, width), { center: true }));
  const money = (label: string, amount: string) => B(amountLines(label, amount, width).map((l) => l.text!));
  const registered = Boolean(bill.invoice && bill.invoice.supplyType !== "UNREGISTERED");
  const paidDoc = bill.kind === "RECEIPT";
  // The name exactly as registered (a GST bill carries the legal name as recorded); type it in capitals to print capitals.
  const name = ascii(bill.restaurant.name);
  const outlet = bill.restaurant.outletName && bill.restaurant.outletName.trim().toLowerCase() !== bill.restaurant.name.trim().toLowerCase() ? bill.restaurant.outletName : null;
  const place = t.showTable ? (bill.table ? `Table: ${bill.table}` : channelText(bill.channel)) : "";
  const big = (label: string, amount: string): Doc => {
    const half = Math.floor(width / 2);
    return label.length + amount.length + 1 <= half ? [{ text: pad(label, amount, half), big: true, bold: true }] : money(label, amount);
  };

  const doc: Doc = [
    ...(paidDoc ? [] : [{ text: "PROFORMA BILL", big: true, bold: true, center: true }, { text: "", bold: true }]),
    ...B(wrap(name, width), { center: true }),
    ...(outlet ? B(wrap(outlet, width), { center: true }) : []),
    ...(paidDoc && bill.token && t.showToken ? [{ text: "", bold: true }, ...tokenBox(ascii(bill.token), width), { text: "", bold: true }] : []),
    ...userLines(t.headerLines),
    ...(bill.restaurant.address && (t.showAddress || bill.invoice) ? B(wrap(bill.restaurant.address, width), { center: true }) : []),
    ...(bill.restaurant.phone && t.showPhone ? B(wrap(`Ph: ${bill.restaurant.phone}`, width), { center: true }) : []),
    ...(bill.invoice?.sellerGstin ? B([`GSTIN: ${bill.invoice.sellerGstin}`], { center: true }) : []),
    ...(bill.restaurant.fssaiNo ? B([`FSSAI: ${bill.restaurant.fssaiNo}`], { center: true }) : []),
    rule,
    ...(paidDoc ? [{ text: registered ? "TAX INVOICE" : "RECEIPT", bold: true, center: true }] : []),
    ...(!paidDoc && bill.token && t.showToken ? [{ text: `TOKEN ${ascii(bill.token)}`, bold: true, center: true }] : []),
    ...B(pair(`Bill No: ${bill.billNo}`, place, width)),
    ...(bill.invoice ? B(pair(`Invoice No: ${bill.invoice.number}`, "", width)) : []),
    ...(bill.invoice && (bill.invoice.buyerName || bill.invoice.buyerGstin) ? B(wrap(ascii(`Bill to: ${bill.invoice.buyerName ?? ""}`), width)) : []),
    ...(bill.invoice?.buyerGstin ? B([`Buyer GSTIN: ${bill.invoice.buyerGstin}`]) : []),
    ...(bill.invoice?.buyerAddress ? B(wrap(ascii(bill.invoice.buyerAddress), width)) : []),
    ...B(pair(`Date: ${opts.at.date}`, `Time: ${opts.at.time}`, width)),
    ...(bill.server ? B(pair(`Server: ${ascii(bill.server)}`, "", width)) : []),
    ...(opts.reprint ? [{ text: "*** REPRINT ***", center: true, bold: true }] : []),
    rule,
  ];

  // Item table: ITEM QTY RATE AMOUNT (the amount column sums to the Subtotal).
  const rows = bill.lines.map((l) => {
    const perUnit = Number(l.unitPrice) + l.modifiers.reduce((a, m) => a + Number(m.priceDelta), 0);
    return { line: l, qty: qtyText(l.qty), price: amt(perUnit), amount: amt(l.lineTotal) };
  });
  const c = itemCols(width, rows);
  doc.push({ text: itemRow(c, "ITEM", "QTY", "RATE", "AMOUNT"), bold: true }, rule);
  for (const r of rows) {
    // A name in a script the printer's font cannot print (e.g. Devanagari) would leave a price with no item: say so.
    const names = wrapAll(ascii(r.line.name).trim() ? r.line.name : "(name not printable)", c.name);
    doc.push({ text: itemRow(c, names[0], r.qty, r.price, r.amount), bold: true });
    for (const more of names.slice(1)) doc.push({ text: more, bold: true });
    if (t.showModifiers) for (const m of r.line.modifiers) for (const x of wrap(`  + ${m.name}`, width)) doc.push({ text: x, bold: true });
    if (Number(r.line.discount) > 0) doc.push(...B(pair("  Item discount", `-${amt(r.line.discount)}`, width)));
    if (r.line.notes && t.showNotes) for (const x of wrap(`  Note: ${r.line.notes}`, width)) doc.push({ text: x, bold: true });
  }
  doc.push(rule, ...money("Subtotal", amt(bill.subtotal)));
  if (Number(bill.discount) > 0) doc.push(...money(discountLabel(bill.discount, bill.subtotal), `-${amt(bill.discount)}`));
  // Service / packaging / delivery charges: after the discount, before tax (services/orderCharges.ts).
  for (const ch of bill.charges ?? []) doc.push(...money(ascii(ch.name), amt(ch.amount)));
  // As on the screen bill (BillView): a GST-registered outlet's invoice prints its own frozen split (CGST + SGST, the
  // odd paisa on SGST, or IGST); an unpaid bill or an outlet without a GSTIN prints the tax per rate, not as GST.
  if (registered) {
    for (const l of bill.invoice!.lines) {
      if (Number(l.ratePct) === 0) continue;
      if (Number(l.igst) > 0) doc.push(...money(`IGST (${Number(l.ratePct)}%)`, amt(l.igst)));
      else doc.push(...money(`CGST (${Number(l.ratePct) / 2}%)`, amt(l.cgst)), ...money(`SGST (${Number(l.ratePct) / 2}%)`, amt(l.sgst)));
    }
  } else {
    for (const x of bill.taxes) doc.push(...money(`Tax (${Number(x.ratePct)}%)`, amt(x.amount)));
  }
  doc.push(rule);

  const collected = bill.payments.filter((p) => p.status === "SUCCESS" || p.status === "PARTIAL" || p.status === "REFUNDED");
  if (paidDoc) {
    // The invoice's total value is always printed (a tax invoice states it); NET PAID, large, is what the guest paid.
    doc.push(...money("GRAND TOTAL", amt(bill.total)));
    if (Number(bill.refunded) > 0) doc.push(...money("Refunded", `-${amt(bill.refunded)}`));
    doc.push(...big("NET PAID", amt(Number(bill.total) - Number(bill.refunded))), rule);
    if (t.paymentLines && collected.length) {
      const dash = { text: "- ".repeat(Math.floor(width / 2)).trimEnd(), bold: true };
      doc.push(dash, { text: "PAYMENT DETAILS:", bold: true });
      for (const p of collected) {
        const parts = [`Mode: ${methodText(p.method)}`, p.ref ? `Txn Ref: ${ascii(p.ref)}` : "", collected.length > 1 || p.share ? amt(p.amount) : ""].filter(Boolean);
        doc.push(...B(wrap(parts.join(" | "), width)));
        if (p.share) doc.push(...B(wrap(`  ${p.share}`, width)));
      }
      doc.push(...B([`Status: ${PAYMENT_STATUS_TEXT[bill.paymentStatus] ?? bill.paymentStatus}`]), dash);
    }
  } else {
    doc.push(...big("GRAND TOTAL", amt(bill.total)));
    const paid = t.paymentLines ? collected : [];
    for (const p of paid) doc.push(...money(`Paid ${methodText(p.method)}${p.share ? ` (${p.share})` : ""}`, amt(p.amount)));
    if (paid.length) doc.push(...money("Balance due", amt(bill.balanceDue)));
    doc.push(rule);
    // Scan to pay: the outlet's UPI id and the exact amount still due. The cashier still records the payment.
    if (bill.restaurant.upiVpa && Number(bill.balanceDue) > 0) {
      doc.push({ qr: upiPayLink(bill.restaurant.upiVpa, bill.restaurant.name, bill.balanceDue, `Bill ${bill.billNo}`) }, { text: "SCAN TO PAY", bold: true, center: true }, ...B([`UPI: ${ascii(bill.restaurant.upiVpa)}`], { center: true }), rule);
    }
  }
  // Join us on WhatsApp: one QR per bill, so not when "Scan to pay" was just printed (the guest scans the wrong one).
  const upiPrinted = !paidDoc && Boolean(bill.restaurant.upiVpa) && Number(bill.balanceDue) > 0;
  const join = t.whatsappNumber && !upiPrinted ? whatsAppJoinLink(t.whatsappNumber, ascii(bill.restaurant.name), bill.billNo) : null;
  if (join) doc.push({ qr: join }, ...B(wrap(stripControl(t.whatsappCaption) || "SCAN FOR OFFERS ON WHATSAPP", width), { center: true }), rule);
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
export type KotLine = { name: string; qty: string | number; modifiers: string[]; notes: string | null; allergens?: string[] };

export type KotData = {
  number: number;
  /** A ticket from a training outlet: printed with the TRAINING band. */
  training?: boolean;
  token?: string | null;
  station: string | null;
  table: string | null;
  channel: string;
  orderRef: string;
  /** When the ticket was sent, as printed: "08:22 PM" (outlet time). */
  createdAt: string;
  /** The day it was sent, as printed: "21/11/2026" (outlet time); missing on older callers. */
  date?: string;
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

/**
 * Header shared by the ticket and its VOID slip (Owner sample, 2026-11-22): a white-on-black banner with the channel
 * and table, the TOKEN in a big black box, then KOT #, date and time, server and station.
 */
function kotHeader(kot: KotData, width: number, timeLabel?: string): Doc {
  const bold = (lines: string[]) => lines.map((text) => ({ text, bold: true }));
  const label = timeLabel ?? (kot.date ? "Date" : "Time");
  const place = [channelText(kot.channel).toUpperCase(), kot.table ? `TABLE ${kotText(kot.table).toUpperCase()}` : ""].filter(Boolean).join(" | ");
  return [
    ...band(place, width),
    ...(kot.token ? [{ text: "", bold: true }, ...tokenBox(kotText(kot.token), width), { text: "", bold: true }] : []),
    ...bold(wrap(`KOT #: ${kot.number}`, width)),
    ...bold(wrap(`${label}: ${[kot.date, kot.createdAt].filter(Boolean).join(" ")}`, width)),
    ...(kot.waiter ? bold(wrap(`Server: ${waiterName(kot.waiter)}`, width)) : []),
    ...bold(wrap(`Station: ${kotText(kot.station?.trim() || "KITCHEN").toUpperCase()}`, width)),
  ];
}

/**
 * An item's lines (Owner sample): "2x Paneer Tikka Masala", a long name wrapping under itself, then each add-on and
 * note as ">> LESS SPICY". `lead` prefixes the VOID slip's lines.
 */
function kotItemLines(it: KotLine, width: number, itemCols: number, big: boolean, lead = ""): Doc {
  const head = `${lead}${qtyText(it.qty)}x `;
  const names = wrapAll(kotText(it.name), Math.max(4, itemCols - head.length));
  const out: Doc = names.map((n, i) => ({ text: (i === 0 ? head : " ".repeat(head.length)) + n, bold: true, ...(big ? { big: true } : {}) }));
  for (const m of it.modifiers) for (const text of wrap(`   >> ${kotText(m).toUpperCase()}`, width)) out.push({ text, bold: true });
  if (it.notes) for (const text of wrap(`   >> ${kotText(it.notes).toUpperCase()}`, width)) out.push({ text, bold: true });
  if (it.allergens?.length) for (const text of wrap(`   !! ALLERGY: ${kotText(it.allergens.join(", ")).toUpperCase()}`, width)) out.push({ text, bold: true });
  return out;
}

/** "Total Items: 3   Total Qty: 4" (quantities as entered: half portions stay "0.5"). */
function kotTotals(items: KotLine[], width: number): Doc {
  const qty = items.reduce((a, i) => a + Number(i.qty), 0);
  return pair(`Total Items: ${items.length}`, `Total Qty: ${qtyText(qty)}`, width).map((text) => ({ text, bold: true }));
}

/**
 * The kitchen ticket in the Owner's sample format (2026-11-22):
 *
 *   ##########  DINE-IN | TABLE 04  ##########   (white on black)
 *                [ TOKEN #108 ]                  (big, white on black)
 *   KOT #: 1042
 *   Date: 21/11/2026 08:14 PM
 *   Server: Rahul
 *   Station: MAIN KITCHEN
 *   ------------------------------------------
 *   2x Paneer Tikka Masala
 *      >> LESS SPICY
 *   1x Butter Naan Basket
 *   ------------------------------------------
 *   Total Items: 2                 Total Qty: 3
 *
 * Every line is bold (a normal-weight line prints grey on a worn kitchen printer). Long names wrap under themselves.
 * An add-on round says so and names the earlier tickets; the order note prints at the foot. `doubleSize` (the printer's
 * "Large print" option, off by default) prints the item lines double size when the roll leaves a readable width.
 */
export function kotDoc(kot: KotData, width: number, opts: { reprint?: boolean; reprintedAt?: string; doubleSize?: boolean }): Doc {
  const doc = kotBody(kot, width, opts);
  return kot.training ? [...trainingBand(width), ...doc] : doc;
}

function kotBody(kot: KotData, width: number, opts: { reprint?: boolean; reprintedAt?: string; doubleSize?: boolean }): Doc {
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
  doc.push(...kotTotals(kot.items, width));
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
  for (const it of kot.items) doc.push(...kotItemLines({ ...it, notes: null, allergens: [] }, width, itemCols, itemsBig, "VOID "));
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

/** The day sales summary as printed (services/daySummary.ts). Structural type, so this file needs no server import. */
export type DaySummaryPrint = {
  outlet: { name: string; address: string | null };
  businessDate: string;
  sales: { orders: number; covers: number; grossSales: number; discounts: number; refunds: number; refundsExTax: number; netSales: number; taxes: number; revenue: number };
  categories: Array<{ category: string; netSales: number }>;
  taxes: Array<{ ratePct: number; cgst: number; sgst: number; igst: number; unclassified: number; total: number }>;
  payments: Array<{ method: string; count: number; collected: number; refunded: number; net: number }>;
  paymentsTotal: number;
  metrics: { sales: number; averageSale: number | null; people: number; averagePerPerson: number | null };
  open: { orders: number; total: number; paid: number; balance: number };
  complimentary: { bills: number; value: number };
  cancelled: { orders: number; value: number };
  channels: Array<{ channel: string; orders: number; netAmount: number }>;
};

/**
 * The day sales summary on the receipt printer (Owner request 2026-11-22, in the style of the Petpooja sales summary):
 * outlet and business day, sales, net sales by category, tax by rate, payments by method, sale metrics, open orders,
 * complimentary and cancelled bills, channels. Every line bold and within `width` columns; a section with no data says so.
 */
export function daySummaryDoc(s: DaySummaryPrint, width: number, opts: { printedAt: Stamp; reprint?: boolean }): Doc {
  const rule = { text: "-".repeat(width), bold: true };
  const B = (lines: string[], style: { center?: boolean } = {}) => lines.map((l) => ({ text: l, bold: true, ...style }));
  const row = (label: string, value: string | number) => B(amountLines(label, typeof value === "number" ? String(value) : value, width).map((l) => l.text!));
  const money = (label: string, v: number) => row(label, amt(v));
  const heading = (t: string) => [{ text: "", bold: true }, { text: t, bold: true }, rule];
  const [y, m, d] = s.businessDate.split("-");

  const doc: Doc = [
    ...B(wrap(ascii(s.outlet.name), width), { center: true }),
    { text: "SALES SUMMARY", big: true, bold: true, center: true },
    ...(s.outlet.address ? B(wrap(s.outlet.address, width), { center: true }) : []),
    ...B(pair(`Business day: ${d}/${m}/${y}`, "", width)),
    ...B(pair(`Printed: ${opts.printedAt.date}`, opts.printedAt.time, width)),
    ...(opts.reprint ? [{ text: "*** REPRINT ***", center: true, bold: true }] : []),
    rule,
    ...money("Gross Sales", s.sales.grossSales),
    ...money("Discounts", -s.sales.discounts),
    ...money("Sales Return (ex-tax)", -s.sales.refundsExTax),
    ...money("Net Sales", s.sales.netSales),
    ...money("Taxes", s.sales.taxes),
    ...money("Refunds (incl. tax)", -s.sales.refunds),
    rule,
    ...money("Total Revenue", s.sales.revenue),
    ...money("Payments", s.paymentsTotal),
    ...money("Balance Due (open orders)", s.open.balance),
  ];

  doc.push(...heading("Net Sale Summary (by category)"));
  if (!s.categories.length) doc.push(...B(["No sales"]));
  for (const c of s.categories) doc.push(...money(c.category, c.netSales));
  doc.push(rule, ...money("Net Sales Total", s.categories.reduce((a, c) => a + c.netSales, 0)));

  doc.push(...heading("Tax Summary"));
  if (!s.taxes.length) doc.push(...B(["No tax charged"]));
  for (const t of s.taxes) {
    if (t.cgst || t.sgst) doc.push(...money(`CGST ${t.ratePct / 2}%`, t.cgst), ...money(`SGST ${t.ratePct / 2}%`, t.sgst));
    if (t.igst) doc.push(...money(`IGST ${t.ratePct}%`, t.igst));
    if (t.unclassified) doc.push(...money(`Tax ${t.ratePct}% (no GSTIN)`, t.unclassified));
  }
  doc.push(rule, ...money("Tax Total", s.taxes.reduce((a, t) => a + t.total, 0)));

  doc.push(...heading("Payment Summary"));
  if (!s.payments.length) doc.push(...B(["No payments"]));
  for (const p of s.payments) {
    doc.push(...money(`${methodText(p.method)} (${p.count})`, p.collected));
    if (p.refunded) doc.push(...money(`  ${methodText(p.method)} refunded`, -p.refunded));
  }
  doc.push(rule, ...money("Payment Total", s.paymentsTotal));

  doc.push(...heading("Sale Metrics"));
  doc.push(
    ...row("No. of Sales", s.metrics.sales),
    ...row("Avg Sale (ex-tax)", s.metrics.averageSale === null ? "-" : amt(s.metrics.averageSale)),
    ...row("No. of People", s.metrics.people),
    ...row("Avg per Person (ex-tax)", s.metrics.averagePerPerson === null ? "-" : amt(s.metrics.averagePerPerson)),
    { text: "", bold: true },
    ...row("No. of Open Orders", s.open.orders),
    ...money("Open Order Total", s.open.total),
    ...money("Open Order Paid", s.open.paid),
    ...money("Open Order Balance", s.open.balance),
  );

  doc.push(...heading("Complimentary and Cancelled"));
  doc.push(...row("Complimentary Bills", s.complimentary.bills), ...money("Complimentary Value", s.complimentary.value), ...row("Cancelled Orders", s.cancelled.orders), ...money("Cancelled Value", s.cancelled.value));

  doc.push(...heading("Channel Summary (net / orders)"));
  if (!s.channels.length) doc.push(...B(["No sales"]));
  for (const c of s.channels) doc.push(...row(`${channelText(c.channel)} (${c.orders})`, amt(c.netAmount)));

  doc.push(rule, { text: "*** END OF SUMMARY ***", bold: true, center: true });
  return doc;
}
