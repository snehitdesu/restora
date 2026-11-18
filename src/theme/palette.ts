/**
 * RESTORA design tokens: ONE source of truth for both themes.
 *
 * tailwind.config.ts turns every value here into a CSS custom property (`--c-<scale>-<step>` as "R G B" channels) and
 * points the Tailwind colour classes at those variables, so `bg-paper`, `text-ink-900`, `border-ink-200`, `bg-brand-600`
 * … switch theme by changing ONE attribute on <html> (`data-theme="light" | "dark"`). No screen hard-codes a theme.
 * tests/ui/theme-contrast.test.ts checks the WCAG contrast of the pairs the components use, in both themes, from this
 * same file.
 *
 * Daylight (Owner spec 2026-11-18): warm cream canvas #F4F1EA, white cards #FFFFFF, recessed warm-grey inputs #EBE6DC,
 * deep espresso sidebar #231915, burnt-orange accent #C85A28.
 * Evening counter (dark): warm charcoal canvas #12100E, espresso-slate cards #1C1917, hairlines = white at 8 % over the
 * card (#2E2B2A), warm off-white text #F5F5F4, luminous semantic accents for dim bars and kitchens.
 *
 * Accessibility notes (measured, see the contrast test):
 *  - White text on #C85A28 is 4.2:1, under the 4.5:1 AA minimum for normal text. #C85A28 is therefore the ACCENT
 *    (brand-500: focus ring, active marks, highlights); buttons with white text use brand-600 #B04A1E (5.5:1), the
 *    same hue one step deeper.
 *  - "pay" #16A34A (Send & Pay) with white text is 3.3:1: allowed only for LARGE BOLD text (≥ 18.66 px bold), which is
 *    how the POS uses it.
 */

type Scale = Record<string, string>;
export type Palette = {
  brand: Scale;
  vanilla: Scale;
  ink: Scale;
  paper: Scale;
  espresso: Scale;
  chrome: Scale;
  ok: Scale;
  warn: Scale;
  bad: Scale;
  info: Scale;
  pay: Scale;
  action: Scale;
  veg: Scale;
  nonveg: Scale;
  beverage: Scale;
};

export const LIGHT: Palette = {
  brand: {
    50: "#FBEEE6",
    100: "#F6D9C8",
    200: "#EDB89A",
    300: "#E19670",
    400: "#D5764B",
    500: "#C85A28", // spec accent: focus ring, active marks, highlights
    600: "#B04A1E", // primary button behind white text (5.5:1)
    700: "#8F3B17", // links, text on tints
    800: "#733014",
    900: "#5A2610",
  },
  vanilla: { 50: "#FEFAF0", 100: "#FBEFD2", 200: "#F6DFA3", 300: "#EFCA6E", 400: "#E4B048", 500: "#CF942B", 600: "#A9741A", 700: "#86580F" },
  ink: {
    50: "#F4F1EA", // spec canvas
    100: "#EBE6DC", // spec recessed inputs, sunken, hover
    200: "#E2DCD0", // hairlines
    300: "#D3CABB", // borders
    400: "#857767", // icons, placeholders (≥ 3:1)
    500: "#6B5E52", // muted text (≥ 4.5:1 on canvas and cards)
    600: "#574A3F",
    700: "#43382F",
    800: "#2E2520",
    900: "#231915", // headline ink (spec espresso)
  },
  paper: { DEFAULT: "#FFFFFF", warm: "#FAF8F3" }, // spec cards
  espresso: { DEFAULT: "#231915", 800: "#2D211C", 700: "#3A2B24", 600: "#4D3A30" }, // spec sidebar
  chrome: { DEFAULT: "#F6F1E9", muted: "#C9BFB3" }, // text on the espresso chrome (sidebar, toasts): light in both themes
  ok: { 50: "#ECF5EC", 100: "#D2E8D2", 500: "#2F7A3B", 600: "#256B31", 700: "#1D5527" },
  warn: { 50: "#FDF3E0", 100: "#F8E1B4", 500: "#B4741A", 600: "#965C10", 700: "#7A4A0C" },
  bad: { 50: "#FCEBE7", 100: "#F5CCC3", 500: "#C0392B", 600: "#A52A1F", 700: "#86221A" },
  info: { 50: "#E8F2F1", 100: "#C9E0DE", 500: "#327574", 600: "#2B6463", 700: "#22504F" },
  pay: { DEFAULT: "#16A34A", hover: "#15803D" }, // spec Send & Pay emerald
  // Solid button fills behind WHITE text (never borrowed from the text/link steps, which flip lightness in dark mode).
  action: { brand: "#B04A1E", "brand-hover": "#8F3B17", "brand-active": "#733014", danger: "#A52A1F", "danger-hover": "#86221A", success: "#256B31", "success-hover": "#1D5527" },
  veg: { DEFAULT: "#16A34A", soft: "#E7F6EC", text: "#166534" },
  nonveg: { DEFAULT: "#DC2626", soft: "#FDECEC", text: "#991B1B" },
  beverage: { DEFAULT: "#2563EB", soft: "#E8EFFD", text: "#1E40AF" },
};

export const DARK: Palette = {
  brand: {
    50: "#2A170E",
    100: "#3A1F12",
    200: "#5A2F19",
    300: "#8A4523",
    400: "#C2602E",
    500: "#E2763F", // luminous accent on charcoal
    600: "#B04A1E", // button behind white text (same as daylight: 5.5:1)
    700: "#F2A27A", // links, text on tints
    800: "#F7C1A2",
    900: "#FBE0D0",
  },
  vanilla: { 50: "#261D0D", 100: "#33270F", 200: "#4A3812", 300: "#8A6A1E", 400: "#D9A93E", 500: "#E8BC52", 600: "#F0CD76", 700: "#F6DFA3" },
  ink: {
    50: "#12100E", // spec canvas
    100: "#24201D", // recessed inputs, sunken, hover
    200: "#2E2B2A", // hairlines: white 8 % over the card (spec rgba(255,255,255,0.08))
    300: "#3D3936", // borders
    400: "#857D77", // icons, placeholders (≥ 3:1 on cards)
    500: "#A8A29E", // muted text
    600: "#C4BEB9",
    700: "#D6D3D1",
    800: "#E7E5E4",
    900: "#F5F5F4", // spec text
  },
  paper: { DEFAULT: "#1C1917", warm: "#201C19" }, // spec cards
  espresso: { DEFAULT: "#0E0C0A", 800: "#1A1613", 700: "#2A231E", 600: "#3A312A" },
  chrome: { DEFAULT: "#F5F5F4", muted: "#A8A29E" },
  ok: { 50: "#0F2418", 100: "#173A26", 500: "#4ADE80", 600: "#22C55E", 700: "#86EFAC" },
  warn: { 50: "#2A1E0A", 100: "#3F2D0E", 500: "#FBBF24", 600: "#F59E0B", 700: "#FCD34D" },
  bad: { 50: "#2C1210", 100: "#4A1D18", 500: "#F87171", 600: "#EF4444", 700: "#FCA5A5" },
  info: { 50: "#0D2524", 100: "#153C3A", 500: "#2DD4BF", 600: "#14B8A6", 700: "#5EEAD4" },
  pay: { DEFAULT: "#16A34A", hover: "#15803D" },
  action: { brand: "#B04A1E", "brand-hover": "#9A4019", "brand-active": "#843614", danger: "#C62828", "danger-hover": "#B71C1C", success: "#15803D", "success-hover": "#166534" },
  veg: { DEFAULT: "#22C55E", soft: "#0F2418", text: "#86EFAC" },
  nonveg: { DEFAULT: "#F87171", soft: "#2C1210", text: "#FCA5A5" },
  beverage: { DEFAULT: "#60A5FA", soft: "#0F1D33", text: "#BFDBFE" },
};

/** "#RRGGBB" → "R G B" (the form Tailwind's `<alpha-value>` needs). */
export function channels(hex: string): string {
  const h = hex.replace("#", "");
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)).join(" ");
}

/** CSS variable name for a scale step: ("ink", "900") → "--c-ink-900"; DEFAULT → "--c-paper". */
export const varName = (scale: string, step: string) => (step === "DEFAULT" ? `--c-${scale}` : `--c-${scale}-${step}`);

/** Every token of a palette as CSS custom properties. */
export function cssVariables(p: Palette): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [scale, steps] of Object.entries(p)) for (const [step, hex] of Object.entries(steps)) out[varName(scale, step)] = channels(hex);
  return out;
}

/** The Tailwind colour map: each class reads its variable, so opacity modifiers (bg-ink-900/50) keep working. */
export function tailwindColors(p: Palette): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  for (const [scale, steps] of Object.entries(p)) {
    out[scale] = {};
    for (const step of Object.keys(steps)) out[scale][step] = `rgb(var(${varName(scale, step)}) / <alpha-value>)`;
  }
  out.accent = out.vanilla; // historical alias used by some screens
  return out;
}
