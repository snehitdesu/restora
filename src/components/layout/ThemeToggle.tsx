"use client";

import { useEffect, useState } from "react";
import { applyTheme, autoTheme, hasChosenTheme, isTheme, readStoredTheme, THEME_STORAGE_KEY, type Theme } from "@/theme/theme";

const Sun = () => (
  <svg viewBox="0 0 24 24" className="h-4 w-4" aria-hidden focusable="false" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round">
    <circle cx="12" cy="12" r="4" />
    <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
  </svg>
);
const Moon = () => (
  <svg viewBox="0 0 24 24" className="h-4 w-4" aria-hidden focusable="false" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
    <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" />
  </svg>
);

/**
 * Sun / Moon pill in the top bar: daylight ↔ evening counter mode. Remembered on this device (localStorage) and
 * followed by every RESTORA window on it (POS and KDS side by side switch together).
 * One switch with a clear state for screen readers ("Evening mode, on/off"); 44 px tall on touch screens.
 */
export function ThemeToggle({ className = "", onChrome = false }: { className?: string; onChrome?: boolean }) {
  const [theme, setTheme] = useState<Theme | null>(null);

  useEffect(() => {
    setTheme(readStoredTheme());
    const onStorage = (e: StorageEvent) => {
      if (e.key === THEME_STORAGE_KEY && isTheme(e.newValue)) {
        document.documentElement.setAttribute("data-theme", e.newValue);
        setTheme(e.newValue);
      }
    };
    window.addEventListener("storage", onStorage);
    // Not chosen on this device: follow the time of day while the screen stays open (checked every 5 minutes).
    const tick = window.setInterval(() => {
      if (hasChosenTheme()) return;
      const next = autoTheme();
      if (document.documentElement.getAttribute("data-theme") !== next) {
        document.documentElement.setAttribute("data-theme", next);
        setTheme(next);
      }
    }, 5 * 60_000);
    return () => { window.removeEventListener("storage", onStorage); window.clearInterval(tick); };
  }, []);

  const dark = theme === "dark";
  // On the espresso operator bar (POS, KDS) the pill sits on dark chrome in both themes: white-tinted surfaces.
  const active = onChrome ? "bg-white/90 shadow-card" : "bg-paper shadow-card";
  const idle = onChrome ? "text-chrome-muted" : "text-ink-500";
  const toggle = () => {
    const next: Theme = dark ? "light" : "dark";
    applyTheme(next);
    setTheme(next);
  };

  return (
    <button
      type="button"
      role="switch"
      aria-checked={dark}
      aria-label="Evening mode"
      title={dark ? "Switch to daylight mode" : "Switch to evening mode"}
      onClick={toggle}
      // Until mounted the server cannot know the stored theme: render neutral, never a wrong state.
      data-theme-ready={theme !== null || undefined}
      className={`relative inline-flex h-11 shrink-0 items-center gap-0.5 rounded-full border p-1 ${onChrome ? "border-white/20 bg-white/10" : "border-ink-300 bg-ink-100"} transition-colors hover:border-ink-400 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500 lg:h-9 ${className}`}
    >
      <span className={`inline-flex h-8 w-8 items-center justify-center rounded-full transition-colors lg:h-7 lg:w-7 ${theme !== null && !dark ? `${active} text-brand-600` : idle}`}>
        <Sun />
      </span>
      <span className={`inline-flex h-8 w-8 items-center justify-center rounded-full transition-colors lg:h-7 lg:w-7 ${dark ? `${active} text-brand-600` : idle}`}>
        <Moon />
      </span>
    </button>
  );
}
