import type { Doc } from "@/integrations/printer/escpos";
import { ascii } from "@/integrations/printer/escpos";
import { PRINTABLE_MM, THERMAL_FONT, THERMAL_INSET_MM } from "@/integrations/printer/html";
import { qrSvgPath } from "@/lib/qrSvg";

/**
 * The bill as the bill printer prints it (Owner format, 2026-11-19), for the browser's print dialog.
 *
 * Same lines (services/printing.ts thermalBillDoc → escpos.ts receiptDoc), same font and same placement as the page a
 * Windows thermal printer receives (html.ts docToHtml): the thermal font (Lucida Console) sized so one line of `chars` characters fills a
 * block 4 mm narrower than the roll's printable width, centred on the page — on an 80 mm roll the text sits at
 * 6–74 mm, inside the TM-T88V's printable 4–76 mm, so nothing is lost at the left edge. The page margin is 0 (the
 * driver's paper size decides the page); on screen the sheet is shown enlarged on a paper card.
 */
export function ThermalBill({ lines, chars, paperWidthMm, label }: { lines: Doc; chars: number; paperWidthMm: 58 | 80; label: string }) {
  const blockMm = PRINTABLE_MM[paperWidthMm] - 2 * THERMAL_INSET_MM;
  const fontMm = blockMm / (chars * 0.6);
  const css =
    `@page{margin:0}` +
    `.thermal-bill{font-family:${THERMAL_FONT};font-size:${fontMm.toFixed(3)}mm;line-height:1.25;width:${blockMm}mm;margin:0 auto;color:#000;background:#fff;-webkit-text-stroke:0.2px #000;print-color-adjust:exact;-webkit-print-color-adjust:exact}` +
    `.thermal-bill .l{white-space:pre-wrap;overflow-wrap:anywhere}.thermal-bill .c{text-align:center}.thermal-bill .b{font-weight:bold}.thermal-bill .x{font-size:2em;line-height:1.15}` +
    `.thermal-bill .i{background:#000;color:#fff;-webkit-text-stroke:0;padding:0.05em 0.3em}.thermal-bill .q svg{display:block;width:30mm;height:30mm;margin:1mm auto}` +
    `@media screen{.thermal-paper{zoom:1.45}}` +
    `@media print{.thermal-paper{box-shadow:none!important;padding:0!important;border:0!important;zoom:1}.thermal-bill{padding-bottom:5mm}}`;
  return (
    <section aria-label={label} data-testid="thermal-bill" data-chars={chars} data-paper={paperWidthMm} className="thermal-paper mx-auto w-fit rounded-md border border-ink-200 bg-white px-3 py-4 shadow-card">
      <style>{css}</style>
      <div className="thermal-bill">
        {lines.filter((l) => !l.raw).map((l, i) => {
          if (l.qr) {
            const { size, d } = qrSvgPath(ascii(l.qr));
            return (
              <div key={i} className="q" role="img" aria-label="UPI QR code: scan to pay">
                <svg xmlns="http://www.w3.org/2000/svg" viewBox={`0 0 ${size} ${size}`} shapeRendering="crispEdges"><rect width={size} height={size} fill="#fff" /><path d={d} fill="#000" /></svg>
              </div>
            );
          }
          const text = ascii(l.text ?? "") || " ";
          return (
            <div key={i} className={["l", l.center && "c", l.bold && "b", l.big && "x"].filter(Boolean).join(" ")}>
              {l.invert ? <span className="i">{text}</span> : text}
            </div>
          );
        })}
      </div>
    </section>
  );
}
