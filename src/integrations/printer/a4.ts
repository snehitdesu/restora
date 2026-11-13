/**
 * The A4 bill / receipt (V6 increment 8; docs/v6/RECEIPT_TEMPLATE_SPECIFICATION.md decision 7). Pure: no I/O.
 *
 * Same renderer as the thermal receipt: the bill goes through `receiptDoc` with the template, at the A4 line width
 * (A4_CHARS), and the lines are set in a monospace page sized for A4 portrait. So the A4 copy, the 58 / 80 mm paper and
 * the editor preview can never disagree about a line or an amount. It is opened in the browser's print dialog; it is
 * never sent to a thermal printer. Self-contained: no scripts, no external resources (a CSP forbids both); every text is
 * escaped.
 */
import type { Bill } from "@/server/services/bill";
import type { ReceiptTemplateConfig } from "@/domain/receiptTemplate";
import { ascii, receiptDoc } from "./escpos";

/** Characters per line on the A4 page (Courier at 10.5 pt across ~170 mm of printable width). */
export const A4_CHARS = 64;

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function a4ReceiptHtml(bill: Bill, opts: { timeLabel: string; reprint?: boolean; template?: ReceiptTemplateConfig }): string {
  const doc = receiptDoc(bill, A4_CHARS, { timeLabel: opts.timeLabel, reprint: opts.reprint, template: opts.template });
  const lines = doc
    .filter((l) => !l.raw)
    .map((l) => {
      const cls = ["l", l.center && "c", l.bold && "b", l.big && "x"].filter(Boolean).join(" ");
      return `<div class="${cls}">${esc(ascii(l.text ?? "")) || "&nbsp;"}</div>`;
    })
    .join("");
  const title = `${bill.kind === "RECEIPT" ? "Receipt" : "Bill"} ${bill.billNo}`;
  return (
    `<!doctype html><html><head><meta charset="utf-8">` +
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">` +
    `<title>${esc(ascii(title))}</title><style>` +
    `@page{size:A4 portrait;margin:20mm}html,body{margin:0;padding:0;background:#fff;color:#000}` +
    `body{font-family:"Courier New",Courier,monospace;font-size:10.5pt;line-height:1.35;width:${A4_CHARS}ch;margin:0 auto}` +
    `.l{white-space:pre-wrap;overflow-wrap:anywhere}.c{text-align:center}.b{font-weight:bold}.x{font-size:1.6em;line-height:1.2}` +
    `</style></head><body data-format="A4" data-chars="${A4_CHARS}">${lines}</body></html>`
  );
}
