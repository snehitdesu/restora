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
import { ascii, type Doc, type DocLine } from "./escpos";
import { qrSvgPath } from "@/lib/qrSvg";

export const PAPER_WIDTHS_MM = [58, 80] as const;

/**
 * Lucida Console first (Owner, 2026-11-22: "bold and clearly visible"): installed on every Windows PC, heavier strokes
 * than Courier New at ticket sizes, and the same 0.6 em character advance, so the column maths below and the measured
 * TM-T88V placement are unchanged. Courier New remains the fallback elsewhere.
 */
export const THERMAL_FONT = `"Lucida Console","Courier New",Courier,monospace`;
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
const DARK_CSS = `body{font-weight:bold;-webkit-text-stroke:0.25px #000;print-color-adjust:exact;-webkit-print-color-adjust:exact}.i{-webkit-text-stroke:0}`;
/**
 * `solid` (bills on a thermal driver): the same black, thickened strokes as the kitchen ticket but normal weight, so the
 * bold lines (name, bill number, TOTAL) still stand out.
 */
const SOLID_CSS = `body{-webkit-text-stroke:0.2px #000;print-color-adjust:exact;-webkit-print-color-adjust:exact}.i{-webkit-text-stroke:0}`;

/**
 * Safety gap (mm) on each side of a kitchen ticket's text block. On the Coders' Cafe TM-T88V (2026-11-18) a page laid
 * out edge to edge across the 72 mm printable width lost ~4 mm at the left: the quantity at the start of each line
 * ("3 x") never printed. The kitchen block is therefore narrower than the printable width and CENTRED on the page,
 * so it lands inside the printable area whether the driver's page starts at the paper edge (80 mm page: block at
 * 6–74 mm, printable 4–76 mm) or at the printable edge (72 mm page: the same 6–74 mm on paper).
 */
export const KITCHEN_INSET_MM = 2;
/** The same safety gap for bills on a Windows-driver thermal printer (Owner, 2026-11-19: bills placed like the KOT). */
export const THERMAL_INSET_MM = KITCHEN_INSET_MM;

/** One document line: text (optionally white on black), or a QR code drawn as an SVG path. */
function lineHtml(l: DocLine): string {
  if (l.qr) {
    const { size, d } = qrSvgPath(ascii(l.qr));
    return `<div class="q"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges"><rect width="${size}" height="${size}" fill="#fff"/><path d="${d}" fill="#000"/></svg></div>`;
  }
  const cls = ["l", l.center && "c", l.bold && "b", l.big && "x"].filter(Boolean).join(" ");
  const text = esc(ascii(l.text ?? "")) || "&nbsp;";
  return `<div class="${cls}">${l.invert ? `<span class="i">${text}</span>` : text}</div>`;
}

export function docToHtml(doc: Doc, opts: { paperWidthMm: number; chars: number; title: string; dark?: boolean; solid?: boolean; insetMm?: number }): string {
  const paper: PaperWidthMm = opts.paperWidthMm === 58 ? 58 : 80;
  const printable = PRINTABLE_MM[paper];
  const chars = Math.max(16, Math.min(64, Math.round(opts.chars) || DEFAULT_CHARS[paper]));
  const inset = Math.max(0, opts.insetMm ?? 0);
  const blockMm = printable - 2 * inset;
  // Monospace advance is 0.6 em: `chars` characters take exactly the block's width.
  const fontMm = (blockMm / (chars * 0.6)).toFixed(3);
  // Without an inset (receipts, bills, previews): the page as before, a block of the printable width.
  const bodyCss = inset
    ? `body{width:auto}.t{width:${blockMm}mm;margin:0 auto}`
    : `body{width:${printable}mm}`;
  const lines = doc
    .filter((l) => !l.raw)
    .map(lineHtml)
    .join("");
  return (
    `<!doctype html><html><head><meta charset="utf-8">` +
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">` +
    `<title>${esc(ascii(opts.title))}</title><style>` +
    `@page{margin:0}html,body{margin:0;padding:0;background:#fff;color:#000}` +
    `body{font-family:${THERMAL_FONT};font-size:${fontMm}mm;line-height:1.25;print-color-adjust:exact;-webkit-print-color-adjust:exact}${bodyCss}` +
    `.l{white-space:pre-wrap;overflow-wrap:anywhere}.c{text-align:center}.b{font-weight:bold}.x{font-size:2em;line-height:1.15}` +
    `.i{background:#000;color:#fff;padding:0.05em 0.3em;box-decoration-break:clone;-webkit-box-decoration-break:clone}` +
    `.q svg{display:block;width:30mm;height:30mm;margin:1mm auto}` +
    `.end{height:5mm}${opts.dark ? DARK_CSS : opts.solid ? SOLID_CSS : ""}</style></head>` +
    (inset
      ? `<body data-paper="${paper}" data-chars="${chars}" data-block-mm="${blockMm}"><div class="t">${lines}</div><div class="end"></div></body></html>`
      : `<body data-paper="${paper}" data-chars="${chars}">${lines}<div class="end"></div></body></html>`)
  );
}
