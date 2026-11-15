/**
 * The page a Windows-installed printer receives (pure function, no I/O). Same Doc as the ESC/POS bytes
 * (escpos.ts), so a ticket on a USB printer carries exactly the lines of the same ticket on a network printer.
 *
 * Layout: the lines are already padded to the printer's characters-per-line; they are set in a monospace font
 * (Courier New: every character is 0.6 em wide) sized so that one line fills the printable width of the roll —
 * 48 mm on 58 mm paper, 72 mm on 80 mm paper, the printable widths of common 58 / 80 mm thermal printers. "Big"
 * lines are double size, like ESC/POS double width + height, and wrap the same way.
 *
 * The page is self-contained (no scripts, no external resources; a CSP forbids both) and is printed by the desktop
 * app in a sandboxed window with JavaScript disabled (desktop/main/hardware.ts).
 */
import { ascii, type Doc } from "./escpos";

export const PAPER_WIDTHS_MM = [58, 80] as const;
export type PaperWidthMm = (typeof PAPER_WIDTHS_MM)[number];

/** Printable width of a thermal roll (mm). */
export const PRINTABLE_MM: Record<PaperWidthMm, number> = { 58: 48, 80: 72 };

/** Characters per line suggested for a roll (Font A: 58 mm = 32, 80 mm = 48). */
export const DEFAULT_CHARS: Record<PaperWidthMm, number> = { 58: 32, 80: 48 };

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/**
 * `dark` (kitchen tickets): every line bold, glyph strokes thickened by a hairline outline (text-stroke does not change
 * the 0.6 em advance, so the layout above still holds) and pure black requested from the driver. Courier New at
 * ~7 pt is a thin-stroke face; on a thermal driver its anti-aliased grey edges are dithered and the ticket prints
 * faint. Receipts and bills do not set it: their pages are unchanged.
 */
const DARK_CSS = `body{font-weight:bold;-webkit-text-stroke:0.25px #000;print-color-adjust:exact;-webkit-print-color-adjust:exact}`;

export function docToHtml(doc: Doc, opts: { paperWidthMm: number; chars: number; title: string; dark?: boolean }): string {
  const paper: PaperWidthMm = opts.paperWidthMm === 58 ? 58 : 80;
  const printable = PRINTABLE_MM[paper];
  const chars = Math.max(16, Math.min(64, Math.round(opts.chars) || DEFAULT_CHARS[paper]));
  // Monospace advance is 0.6 em: `chars` characters take exactly the printable width.
  const fontMm = (printable / (chars * 0.6)).toFixed(3);
  const lines = doc
    .filter((l) => !l.raw)
    .map((l) => {
      const cls = ["l", l.center && "c", l.bold && "b", l.big && "x"].filter(Boolean).join(" ");
      return `<div class="${cls}">${esc(ascii(l.text ?? "")) || "&nbsp;"}</div>`;
    })
    .join("");
  return (
    `<!doctype html><html><head><meta charset="utf-8">` +
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">` +
    `<title>${esc(ascii(opts.title))}</title><style>` +
    `@page{margin:0}html,body{margin:0;padding:0;background:#fff;color:#000}` +
    `body{width:${printable}mm;font-family:"Courier New",Courier,monospace;font-size:${fontMm}mm;line-height:1.25}` +
    `.l{white-space:pre-wrap;overflow-wrap:anywhere}.c{text-align:center}.b{font-weight:bold}.x{font-size:2em;line-height:1.15}` +
    `.end{height:5mm}${opts.dark ? DARK_CSS : ""}</style></head>` +
    `<body data-paper="${paper}" data-chars="${chars}">${lines}<div class="end"></div></body></html>`
  );
}
