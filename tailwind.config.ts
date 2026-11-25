import type { Config } from "tailwindcss";
import plugin from "tailwindcss/plugin";
import { cssVariables, DARK, LIGHT, tailwindColors } from "./src/theme/palette";

/**
 * RESTORA design tokens: Tactile High-Density POS & ERP design system (Owner spec, 2026-11-18).
 *
 * Two themes, one set of class names. Every colour scale (brand, vanilla/accent, ink, paper, espresso, chrome, ok /
 * warn / bad / info, pay, action, veg / nonveg / beverage) is defined ONCE, for both themes, in src/theme/palette.ts
 * and emitted below as CSS variables; `data-theme="light" | "dark"` on <html> picks the set:
 *   - Daylight: cream canvas #F4F1EA, white cards, recessed #EBE6DC inputs, espresso #231915 sidebar, #C85A28 accent.
 *   - Evening counter: charcoal #12100E canvas, #1C1917 cards, white-8 % hairlines, #F5F5F4 text, luminous accents.
 * tests/ui/theme-contrast.test.ts checks the WCAG contrast of the pairs the components use in both themes.
 */
const config: Config = {
  content: ["./src/**/*.{ts,tsx}"],
  // `dark:` variants follow the theme attribute (set before first paint by the root layout), not the OS setting.
  darkMode: ["selector", '[data-theme="dark"]'],
  theme: {
    extend: {
      // `coarse:` = a touch screen (finger, not mouse): controls grow to the 44 px touch minimum (UX fix list 2026-11-25).
      screens: { coarse: { raw: "(pointer: coarse)" } },
      // Every colour reads a CSS variable from src/theme/palette.ts (daylight + evening counter themes).
      colors: tailwindColors(LIGHT),
      fontFamily: {
        sans: ["var(--font-inter)", "Inter", "ui-sans-serif", "system-ui", "-apple-system", "Segoe UI", "Roboto", "Arial", "sans-serif"],
        display: ["var(--font-display)", "Georgia", "Cambria", "Times New Roman", "serif"],
        mono: ["ui-monospace", "SFMono-Regular", "Menlo", "monospace"],
      },
      borderRadius: {
        md: "0.375rem",
        lg: "0.5rem",
        xl: "0.75rem",
        "2xl": "1rem",
      },
      boxShadow: {
        xs: "0 1px 0 0 rgb(36 24 15 / 0.06)",
        // Owner spec: soft layered elevation instead of flat 1 px borders.
        card: "0 2px 6px rgba(28, 22, 18, 0.05), 0 1px 2px rgba(28, 22, 18, 0.04)",
        raised: "0 2px 0 0 rgb(36 24 15 / 0.05), 0 8px 20px -10px rgb(36 24 15 / 0.22)",
        pop: "0 14px 34px -10px rgb(36 24 15 / 0.30), 0 2px 8px -4px rgb(36 24 15 / 0.14)",
        // Retro "printed" offset shadow for emphasis surfaces (hero KPI, dialogs).
        print: "3px 3px 0 0 rgb(36 24 15 / 0.9)",
        focus: "0 0 0 3px rgb(200 90 53 / 0.35)",
      },
      letterSpacing: {
        eyebrow: "0.14em",
      },
      keyframes: {
        "fade-in": { from: { opacity: "0" }, to: { opacity: "1" } },
        "slide-up": { from: { opacity: "0", transform: "translateY(6px)" }, to: { opacity: "1", transform: "translateY(0)" } },
        "scale-in": { from: { opacity: "0", transform: "scale(0.98)" }, to: { opacity: "1", transform: "scale(1)" } },
        shimmer: { "100%": { transform: "translateX(100%)" } },
        shake: { "0%, 100%": { transform: "translateX(0)" }, "20%, 60%": { transform: "translateX(-6px)" }, "40%, 80%": { transform: "translateX(6px)" } },
      },
      animation: {
        "fade-in": "fade-in 0.15s ease-out",
        "slide-up": "slide-up 0.18s ease-out",
        "scale-in": "scale-in 0.14s ease-out",
        shake: "shake 0.32s ease-in-out",
      },
    },
  },
  plugins: [
    // Both themes' variables. The marketing site and printed documents pin themselves to daylight (data-theme="light").
    plugin(({ addBase }) => {
      addBase({
        ':root, [data-theme="light"]': { ...cssVariables(LIGHT), "color-scheme": "light" },
        '[data-theme="dark"]': { ...cssVariables(DARK), "color-scheme": "dark" },
        // Bills, KOT previews and reports print in the daylight palette whatever the screen theme.
        "@media print": { ':root, [data-theme]': { ...cssVariables(LIGHT), "color-scheme": "light" } },
      });
    }),
  ],
};

export default config;
