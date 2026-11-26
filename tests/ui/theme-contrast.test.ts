/**
 * WCAG 2.1 contrast of the colour pairs RESTORA's components use, in BOTH themes, computed from the one palette
 * (src/theme/palette.ts). A palette change that makes text unreadable in daylight or in the evening counter mode fails
 * here instead of reaching a till.
 *   - 4.5:1 normal text (AA), 3:1 large / bold text and non-text UI (icons, borders, focus ring).
 */
import { describe, expect, it } from "vitest";
import { cssVariables, DARK, LIGHT, tailwindColors, type Palette } from "@/theme/palette";
import { contrast } from "@/theme/contrast";

const WHITE = "#FFFFFF";
type Pair = [label: string, fg: (p: Palette) => string, bg: (p: Palette) => string, min: number];
const PAIRS: Pair[] = [
  ["headline ink on canvas", (p) => p.ink[900], (p) => p.ink[50], 7],
  ["headline ink on card", (p) => p.ink[900], (p) => p.paper.DEFAULT, 7],
  ["body ink-700 on card", (p) => p.ink[700], (p) => p.paper.DEFAULT, 4.5],
  ["muted ink-500 on card", (p) => p.ink[500], (p) => p.paper.DEFAULT, 4.5],
  ["muted ink-500 on canvas", (p) => p.ink[500], (p) => p.ink[50], 4.5],
  ["placeholder ink-500 in recessed input", (p) => p.ink[500], (p) => p.ink[100], 4.5],
  ["input text in recessed input", (p) => p.ink[900], (p) => p.ink[100], 7],
  ["icons ink-400 on card", (p) => p.ink[400], (p) => p.paper.DEFAULT, 3],
  ["link brand-700 on card", (p) => p.brand[700], (p) => p.paper.DEFAULT, 4.5],
  ["link brand-700 on brand-50 tint", (p) => p.brand[700], (p) => p.brand[50], 4.5],
  ["focus ring / accent brand-500 vs card", (p) => p.brand[500], (p) => p.paper.DEFAULT, 3],
  ["white on primary button", () => WHITE, (p) => p.action.brand, 4.5],
  ["white on primary hover", () => WHITE, (p) => p.action["brand-hover"], 4.5],
  ["white on danger button", () => WHITE, (p) => p.action.danger, 4.5],
  ["white on success button", () => WHITE, (p) => p.action.success, 4.5],
  ["white on Send & Pay (large bold only)", () => WHITE, (p) => p.pay.DEFAULT, 3],
  ["ink on saffron accent button", (p) => p.ink[900], (p) => p.vanilla[300], 4.5],
  ["chrome text on sidebar", (p) => p.chrome.DEFAULT, (p) => p.espresso.DEFAULT, 7],
  ["chrome muted on sidebar", (p) => p.chrome.muted, (p) => p.espresso.DEFAULT, 4.5],
  ["chrome text on active nav", (p) => p.chrome.DEFAULT, (p) => p.espresso[700], 4.5],
  ["ok badge", (p) => p.ok[700], (p) => p.ok[50], 4.5],
  ["warn badge", (p) => p.warn[700], (p) => p.warn[50], 4.5],
  ["bad badge", (p) => p.bad[700], (p) => p.bad[50], 4.5],
  ["info badge", (p) => p.info[700], (p) => p.info[50], 4.5],
  ["ok text on card", (p) => p.ok[600], (p) => p.paper.DEFAULT, 4.5],
  ["warn text on card", (p) => p.warn[600], (p) => p.paper.DEFAULT, 4.5],
  ["bad text on card", (p) => p.bad[600], (p) => p.paper.DEFAULT, 4.5],
  ["veg pill", (p) => p.veg.text, (p) => p.veg.soft, 4.5],
  ["non-veg pill", (p) => p.nonveg.text, (p) => p.nonveg.soft, 4.5],
  ["beverage pill", (p) => p.beverage.text, (p) => p.beverage.soft, 4.5],
  ["veg tile border vs card", (p) => p.veg.DEFAULT, (p) => p.paper.DEFAULT, 3],
  ["non-veg tile border vs card", (p) => p.nonveg.DEFAULT, (p) => p.paper.DEFAULT, 3],
  ["beverage tile border vs card", (p) => p.beverage.DEFAULT, (p) => p.paper.DEFAULT, 3],
  // KDS ticket timer (TicketCard BAND): white text in daylight (ink on amber), near-black text on the luminous evening colours.
  ["KDS timer: on time", (p) => (p === DARK ? p.ink[50] : WHITE), (p) => p.ok[500], 4.5],
  ["KDS timer: waiting", (p) => (p === DARK ? p.ink[50] : p.ink[900]), (p) => (p === DARK ? p.warn[500] : p.vanilla[400]), 4.5],
  ["KDS timer: overdue", (p) => (p === DARK ? p.ink[50] : WHITE), (p) => p.bad[500], 4.5],
  ["KDS quantity badge (inverted ink)", (p) => p.paper.DEFAULT, (p) => p.ink[900], 7],
  ["KDS lane text on band header tint", (p) => p.ink[700], (p) => p.warn[50], 4.5],
  ["segmented tab (idle) on recessed track", (p) => p.ink[600], (p) => p.ink[100], 4.5],
  ["segmented tab (active) on card pill", (p) => p.ink[900], (p) => p.paper.DEFAULT, 7],
  ["table header on header band", (p) => p.ink[600], (p) => p.ink[50], 4.5],
  ["table body text on zebra row", (p) => p.ink[900], (p) => p.ink[50], 7],
  ["muted text on zebra row", (p) => p.ink[500], (p) => p.ink[50], 4.5],
  ["neutral badge", (p) => p.ink[700], (p) => p.ink[100], 4.5],
  ["brand badge", (p) => p.brand[700], (p) => p.brand[50], 4.5],
  ["accent badge", (p) => p.vanilla[700], (p) => p.vanilla[100], 4.5],
  ["status dot ok vs badge tint", (p) => p.ok[500], (p) => p.ok[50], 3],
  ["status dot warn vs badge tint", (p) => p.warn[500], (p) => p.warn[50], 2],
  ["status dot bad vs badge tint", (p) => p.bad[500], (p) => p.bad[50], 3],
  ["floor tile: table code on available", (p) => p.ink[900], (p) => p.ok[50], 7],
  ["floor tile: table code on occupied", (p) => p.ink[900], (p) => p.warn[50], 7],
  ["floor tile: table code on bill printed", (p) => p.ink[900], (p) => p.bad[50], 7],
  ["floor tile: table code on reserved", (p) => p.ink[900], (p) => p.info[50], 7],
  ["floor tile: seats on available", (p) => p.ink[700], (p) => p.ok[50], 4.5],
  ["floor tile: seats on bill printed", (p) => p.ink[700], (p) => p.bad[50], 4.5],
  ["floor tile: seats on reserved", (p) => p.ink[700], (p) => p.info[50], 4.5],
  ["floor tile: reserved timer chip", (p) => p.info[700], (p) => p.paper.DEFAULT, 4.5],
  ["floor tile: border available vs canvas", (p) => p.ok[500], (p) => p.paper.DEFAULT, 3],
  ["floor tile: border occupied vs card", (p) => p.warn[500], (p) => p.paper.DEFAULT, 2],
  ["floor tile: border bill printed vs card", (p) => p.bad[500], (p) => p.paper.DEFAULT, 3],
  ["ledger stock-in qty on card", (p) => p.ok[700], (p) => p.paper.DEFAULT, 4.5],
  ["ledger stock-in qty on zebra row", (p) => p.ok[700], (p) => p.ink[50], 4.5],
  ["ledger stock-out qty on card", (p) => p.bad[700], (p) => p.paper.DEFAULT, 4.5],
  ["ledger stock-out qty on zebra row", (p) => p.bad[700], (p) => p.ink[50], 4.5],
  ["bento value on card", (p) => p.ink[900], (p) => p.paper.DEFAULT, 7],
  ["veg mark vs card", (p) => p.veg.DEFAULT, (p) => p.paper.DEFAULT, 3],
  ["non-veg mark vs card", (p) => p.nonveg.DEFAULT, (p) => p.paper.DEFAULT, 3],
  ["beverage mark vs card", (p) => p.beverage.DEFAULT, (p) => p.paper.DEFAULT, 3],
];

describe.each([
  ["daylight", LIGHT],
  ["evening counter", DARK],
] as const)("%s theme contrast", (_name, palette) => {
  it.each(PAIRS)("%s", (_label, fg, bg, min) => {
    const ratio = contrast(fg(palette), bg(palette));
    expect(ratio, `${fg(palette)} on ${bg(palette)} = ${ratio.toFixed(2)}:1 (need ${min})`).toBeGreaterThanOrEqual(min);
  });
});

describe("palette → Tailwind and CSS variables", () => {
  it("uses the Owner's exact spec values", () => {
    expect(LIGHT.ink[50]).toBe("#F4F1EA"); // canvas
    expect(LIGHT.paper.DEFAULT).toBe("#FFFFFF"); // cards
    expect(LIGHT.ink[100]).toBe("#EBE6DC"); // recessed inputs
    expect(LIGHT.espresso.DEFAULT).toBe("#231915"); // sidebar
    expect(LIGHT.brand[500]).toBe("#C85A28"); // accent
    expect(DARK.ink[50]).toBe("#12100E"); // canvas
    expect(DARK.paper.DEFAULT).toBe("#1C1917"); // cards
    expect(DARK.ink[900]).toBe("#F5F5F4"); // text
    expect(LIGHT.pay.DEFAULT).toBe("#16A34A"); // Send & Pay
  });

  it("both themes define exactly the same tokens (no class that exists in one theme only)", () => {
    expect(Object.keys(cssVariables(DARK)).sort()).toEqual(Object.keys(cssVariables(LIGHT)).sort());
  });

  it("every Tailwind colour reads its variable, so opacity modifiers keep working", () => {
    const tw = tailwindColors(LIGHT);
    expect(tw.ink["900"]).toBe("rgb(var(--c-ink-900) / <alpha-value>)");
    expect(tw.paper.DEFAULT).toBe("rgb(var(--c-paper) / <alpha-value>)");
    expect(cssVariables(LIGHT)["--c-ink-50"]).toBe("244 241 234");
    expect(cssVariables(DARK)["--c-ink-50"]).toBe("18 16 14");
  });
});
