// @vitest-environment jsdom
/**
 * Daylight / evening theme: the pre-paint bootstrap, the Sun/Moon switch, persistence (localStorage) and other windows.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeToggle } from "@/components/layout/ThemeToggle";
import { THEME_BOOTSTRAP, THEME_STORAGE_KEY, autoTheme, readStoredTheme } from "@/theme/theme";

const html = () => document.documentElement;
const runBootstrap = () => new Function(THEME_BOOTSTRAP)();

// The default follows the time of day (context-aware evening mode): these tests run at midday unless they say otherwise.
const NOON = new Date(2026, 10, 25, 12, 0, 0);
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOON });
  localStorage.clear();
  html().setAttribute("data-theme", "light");
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("pre-paint bootstrap (runs in <head> before React)", () => {
  it("applies a stored evening choice before the first paint", () => {
    localStorage.setItem(THEME_STORAGE_KEY, "dark");
    runBootstrap();
    expect(html().getAttribute("data-theme")).toBe("dark");
  });

  it("by day, falls back to daylight for no value, an unknown value, or blocked storage", () => {
    runBootstrap();
    expect(html().getAttribute("data-theme")).toBe("light");
    localStorage.setItem(THEME_STORAGE_KEY, "purple");
    runBootstrap();
    expect(html().getAttribute("data-theme")).toBe("light");
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(() => runBootstrap()).not.toThrow();
    expect(html().getAttribute("data-theme")).toBe("light");
    expect(readStoredTheme()).toBe("light");
  });

  it("with no choice made, evening mode from 19:00 to 06:00, and the kitchen display dark at any hour", () => {
    vi.setSystemTime(new Date(2026, 10, 25, 19, 30));
    runBootstrap();
    expect(html().getAttribute("data-theme")).toBe("dark");
    expect(autoTheme(new Date(2026, 10, 25, 5, 59), "/pos")).toBe("dark");
    expect(autoTheme(new Date(2026, 10, 25, 6, 0), "/pos")).toBe("light");
    expect(autoTheme(new Date(2026, 10, 25, 12, 0), "/kitchen")).toBe("dark");
    expect(autoTheme(new Date(2026, 10, 25, 12, 0), "/kitchens-list")).toBe("light");
    // A choice made with the switch always wins.
    localStorage.setItem(THEME_STORAGE_KEY, "light");
    runBootstrap();
    expect(html().getAttribute("data-theme")).toBe("light");
  });
});

describe("Sun / Moon switch", () => {
  it("switches the whole app, remembers the choice, and switches back", async () => {
    const user = userEvent.setup();
    render(<ThemeToggle />);
    const sw = screen.getByRole("switch", { name: "Evening mode" });
    expect(sw).toHaveAttribute("aria-checked", "false");

    await user.click(sw);
    expect(html().getAttribute("data-theme")).toBe("dark");
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("dark");
    expect(sw).toHaveAttribute("aria-checked", "true");

    await user.click(sw);
    expect(html().getAttribute("data-theme")).toBe("light");
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("light");
  });

  it("shows the stored choice after a reload (a fresh mount)", () => {
    localStorage.setItem(THEME_STORAGE_KEY, "dark");
    render(<ThemeToggle />);
    expect(screen.getByRole("switch", { name: "Evening mode" })).toHaveAttribute("aria-checked", "true");
  });

  it("follows a change made in another RESTORA window on this device (POS and KDS side by side)", () => {
    render(<ThemeToggle />);
    act(() => {
      window.dispatchEvent(new StorageEvent("storage", { key: THEME_STORAGE_KEY, newValue: "dark" }));
    });
    expect(html().getAttribute("data-theme")).toBe("dark");
    expect(screen.getByRole("switch", { name: "Evening mode" })).toHaveAttribute("aria-checked", "true");
    // Unrelated keys and garbage values are ignored.
    act(() => {
      window.dispatchEvent(new StorageEvent("storage", { key: THEME_STORAGE_KEY, newValue: "neon" }));
      window.dispatchEvent(new StorageEvent("storage", { key: "something-else", newValue: "light" }));
    });
    expect(html().getAttribute("data-theme")).toBe("dark");
  });

  it("still switches when storage is blocked (private mode): the choice just is not remembered", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    const user = userEvent.setup();
    render(<ThemeToggle />);
    await user.click(screen.getByRole("switch", { name: "Evening mode" }));
    expect(html().getAttribute("data-theme")).toBe("dark");
  });
});
