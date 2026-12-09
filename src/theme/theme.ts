/**
 * Theme selection: daylight ("light") or evening counter ("dark").
 *
 * - The choice is stored per device in localStorage under THEME_STORAGE_KEY and survives reloads and restarts.
 * - THEME_BOOTSTRAP runs in <head> before the page paints (root layout), so a reload never flashes the other theme.
 * - Until someone on the device chooses (UX fix list 2026-11-25, context-aware evening mode) the theme follows the
 *   time of day: evening counter mode from 19:00 to 06:00, daylight otherwise; the kitchen display is dark by default
 *   (less glare over the pass). A choice made with the Sun / Moon switch always wins and is remembered.
 * - Storage that cannot be read (private mode, blocked) is treated as "not chosen": the time-of-day default applies.
 */
export type Theme = "light" | "dark";
export const THEME_STORAGE_KEY = "restora-theme";
export const DEFAULT_THEME: Theme = "light";

export const isTheme = (v: unknown): v is Theme => v === "light" || v === "dark";

/** Evening counter mode from this hour (inclusive) until EVENING_UNTIL (exclusive), local time. */
export const EVENING_FROM = 19;
export const EVENING_UNTIL = 6;

/** The theme when nobody on this device has chosen one: by time of day; the kitchen display dark. */
export function autoTheme(now: Date = new Date(), path: string = typeof window === "undefined" ? "/" : window.location.pathname): Theme {
  if (path === "/kitchen" || path.startsWith("/kitchen/")) return "dark";
  const h = now.getHours();
  return h >= EVENING_FROM || h < EVENING_UNTIL ? "dark" : "light";
}

/** Inline, dependency-free; must stay tiny and never throw (it runs before React). Same rule as autoTheme. */
export const THEME_BOOTSTRAP = `(function(){var a=function(){try{var p=location.pathname;if(p==="/kitchen"||p.indexOf("/kitchen/")===0)return"dark";var h=new Date().getHours();return h>=${EVENING_FROM}||h<${EVENING_UNTIL}?"dark":"light"}catch(e){return"light"}};var t=null;try{t=localStorage.getItem(${JSON.stringify(THEME_STORAGE_KEY)})}catch(e){}document.documentElement.setAttribute("data-theme",t==="dark"||t==="light"?t:a())})();`;

/** Has someone on this device chosen a theme with the switch? */
export function hasChosenTheme(): boolean {
  try {
    return isTheme(window.localStorage.getItem(THEME_STORAGE_KEY));
  } catch {
    return false;
  }
}

export function readStoredTheme(): Theme {
  try {
    const v = window.localStorage.getItem(THEME_STORAGE_KEY);
    return isTheme(v) ? v : autoTheme();
  } catch {
    return autoTheme();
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
