import { create } from "qrcode";

/** The QR matrix as one SVG path (dark modules), with the 4-module quiet zone scanners need. */
export function qrSvgPath(text: string): { size: number; d: string } {
  const qr = create(text, { errorCorrectionLevel: "M" });
  const n = qr.modules.size;
  const parts: string[] = [];
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (qr.modules.get(x, y)) parts.push(`M${x + 4} ${y + 4}h1v1h-1z`);
  return { size: n + 8, d: parts.join("") };
}

/** A standalone SVG document for printing / downloading. */
export function qrSvgDocument(text: string, caption?: string): string {
  const { size, d } = qrSvgPath(text);
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
  const h = caption ? size + 6 : size;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${h}" width="${size * 10}" height="${h * 10}" shape-rendering="crispEdges"><rect width="${size}" height="${h}" fill="#fff"/><path d="${d}" fill="#000"/>${caption ? `<text x="${size / 2}" y="${size + 3}" font-family="sans-serif" font-size="2.6" text-anchor="middle" fill="#000">${esc(caption)}</text>` : ""}</svg>`;
}

// ---------------------------------------------------------------- branded QR card (roadmap G-29)

/**
 * Card colours: the band behind the restaurant's name. Each is dark enough for white text (contrast above 7:1); the QR
 * itself always stays black on white with its quiet zone, so a phone reads it whatever the band.
 */
export const QR_CARD_COLOURS = {
  espresso: { label: "Espresso", hex: "#3a2b24" },
  charcoal: { label: "Charcoal", hex: "#1f2937" },
  forest: { label: "Forest", hex: "#14532d" },
  navy: { label: "Navy", hex: "#1e3a8a" },
  maroon: { label: "Maroon", hex: "#7f1d1d" },
} as const;
export type QrCardColour = keyof typeof QR_CARD_COLOURS;
/** Printed sizes in millimetres: an A6 table tent and a square sticker. */
export const QR_CARD_SIZES = { tent: { label: "Table tent (A6, 105 × 148 mm)", w: 105, h: 148 }, sticker: { label: "Sticker (80 × 80 mm)", w: 80, h: 80 } } as const;
export type QrCardSize = keyof typeof QR_CARD_SIZES;
export const QR_CARD_DEFAULT_LINE = "Scan to see the menu and order";

const escXml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
/** Shorten a line so it fits the card at the font size used (about 0.55 em per character). */
const fit = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);

/**
 * A printable QR card as one SVG in real millimetres (prints at true size): the restaurant's name on a coloured band,
 * the code black on white, the table (or "Any table") large, and an instruction line.
 */
export function qrCardSvg(o: { url: string; restaurant: string; label: string; line?: string; colour?: QrCardColour; size?: QrCardSize }): string {
  const size = QR_CARD_SIZES[o.size ?? "tent"] ?? QR_CARD_SIZES.tent;
  const band = (QR_CARD_COLOURS[o.colour ?? "espresso"] ?? QR_CARD_COLOURS.espresso).hex;
  const { size: n, d } = qrSvgPath(o.url);
  const { w, h } = size;
  const tent = h > w;
  const bandH = tent ? 24 : 16;
  const qrSide = tent ? 70 : 44;
  const qrX = (w - qrSide) / 2;
  const qrY = bandH + (tent ? 10 : 4);
  const scale = qrSide / n;
  const nameSize = tent ? 7 : 5.5;
  const labelY = qrY + qrSide + (tent ? 14 : 8);
  const lineY = labelY + (tent ? 10 : 6.5);
  const chars = (fontMm: number) => Math.floor(w / (fontMm * 0.55)) - 2;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}mm" height="${h}mm">`,
    `<rect width="${w}" height="${h}" fill="#ffffff"/>`,
    `<rect width="${w}" height="${bandH}" fill="${band}"/>`,
    `<text x="${w / 2}" y="${bandH / 2 + nameSize / 3}" font-family="Georgia, 'Times New Roman', serif" font-size="${nameSize}" font-weight="700" text-anchor="middle" fill="#ffffff">${escXml(fit(o.restaurant.trim() || "Welcome", chars(nameSize)))}</text>`,
    `<g transform="translate(${qrX} ${qrY}) scale(${scale})" shape-rendering="crispEdges"><rect width="${n}" height="${n}" fill="#ffffff"/><path d="${d}" fill="#000000"/></g>`,
    `<text x="${w / 2}" y="${labelY}" font-family="Arial, Helvetica, sans-serif" font-size="${tent ? 9 : 6}" font-weight="700" text-anchor="middle" fill="#111111">${escXml(fit(o.label, chars(tent ? 9 : 6)))}</text>`,
    `<text x="${w / 2}" y="${lineY}" font-family="Arial, Helvetica, sans-serif" font-size="${tent ? 4.2 : 3.2}" text-anchor="middle" fill="#374151">${escXml(fit((o.line ?? QR_CARD_DEFAULT_LINE).trim() || QR_CARD_DEFAULT_LINE, chars(tent ? 4.2 : 3.2)))}</text>`,
    `</svg>`,
  ].join("");
}
