/**
 * Theme selection: daylight ("light") or evening counter ("dark").
 *
 * - The choice is stored per device in localStorage under THEME_STORAGE_KEY and survives reloads and restarts.
 * - THEME_BOOTSTRAP runs in <head> before the page paints (root layout), so a reload never flashes the other theme.
 * - Anything unreadable (private mode, blocked storage, an unknown value) falls back to daylight, the default.
 */
export type Theme = "light" | "dark";
export const THEME_STORAGE_KEY = "restora-theme";
export const DEFAULT_THEME: Theme = "light";

export const isTheme = (v: unknown): v is Theme => v === "light" || v === "dark";

/** Inline, dependency-free; must stay tiny and never throw (it runs before React). */
export const THEME_BOOTSTRAP = `(function(){try{var t=localStorage.getItem(${JSON.stringify(THEME_STORAGE_KEY)});document.documentElement.setAttribute("data-theme",t==="dark"?"dark":"light")}catch(e){document.documentElement.setAttribute("data-theme","light")}})();`;

export function readStoredTheme(): Theme {
  try {
    const v = window.localStorage.getItem(THEME_STORAGE_KEY);
    return isTheme(v) ? v : DEFAULT_THEME;
  } catch {
    return DEFAULT_THEME;
  }
}

/** Apply a theme now and remember it for this device. A short colour transition, except for reduced motion. */
export function applyTheme(theme: Theme): void {
  const root = document.documentElement;
  const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  if (!reduce) {
    root.classList.add("theme-transition");
    window.setTimeout(() => root.classList.remove("theme-transition"), 200);
  }
  root.setAttribute("data-theme", theme);
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    /* storage blocked: the theme still applies for this page */
  }
}
