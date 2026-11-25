// @vitest-environment jsdom
/**
 * Counter feedback (UX fix list 2026-11-25, batch 1): chimes for new kitchen tickets and QR orders, the per-device
 * sound switch, the connection banner's wording per edition, and touch-size buttons.
 */
import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, render, renderHook, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { playChime, setSoundOn, unlockSound, useChimeOnIncrease } from "@/lib/sound";
import { SoundToggle } from "@/components/ui/SoundToggle";
import { ConnectionBanner } from "@/components/layout/ConnectionBanner";
import { Button } from "@/components/ui/Button";

let oscillators = 0;
class FakeAudioContext {
  state: "suspended" | "running" = "suspended";
  currentTime = 0;
  destination = {};
  resume() { this.state = "running"; return Promise.resolve(); }
  createOscillator() { oscillators++; return { type: "", frequency: { value: 0 }, connect: (n: unknown) => n, start() {}, stop() {} }; }
  createGain() { return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect: (n: unknown) => n }; }
}

beforeEach(() => {
  oscillators = 0;
  vi.stubGlobal("AudioContext", FakeAudioContext);
  localStorage.clear();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("chimes", () => {
  it("are silent until audio is unlocked by a tap, then play; the switch turns them off for this device", async () => {
    expect(playChime("newTicket")).toBe(false); // the browser still blocks sound
    await unlockSound();
    expect(playChime("newTicket")).toBe(true);
    expect(oscillators).toBe(2);
    expect(playChime("newOrder")).toBe(true);
    expect(oscillators).toBe(5);
    setSoundOn(false);
    expect(playChime("newTicket")).toBe(false);
    expect(localStorage.getItem("restora.sound")).toBe("off");
    setSoundOn(true);
  });

  it("chime when the count goes up, never for the first value or a decrease", async () => {
    await unlockSound();
    const { rerender } = renderHook(({ n }) => useChimeOnIncrease(n, "newOrder"), { initialProps: { n: 2 } });
    expect(oscillators).toBe(0); // opening the POS with 2 waiting is silent
    rerender({ n: 3 });
    expect(oscillators).toBe(3);
    rerender({ n: 1 });
    rerender({ n: 1 });
    expect(oscillators).toBe(3);
  });

  it("the toggle shows on / off and switches", async () => {
    await unlockSound();
    render(<SoundToggle />);
    const b = screen.getByRole("button", { name: /Sound on/ });
    expect(b).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(b);
    expect(screen.getByRole("button", { name: /Sound off/ })).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(screen.getByRole("button", { name: /Sound off/ }));
    expect(screen.getByRole("button", { name: /Sound on/ })).toBeInTheDocument();
  });
});

describe("connection banner", () => {
  const goOffline = (off: boolean) => {
    Object.defineProperty(navigator, "onLine", { configurable: true, get: () => !off });
    act(() => { window.dispatchEvent(new Event(off ? "offline" : "online")); });
  };
  afterEach(() => goOffline(false));

  it("desktop: billing keeps working; hosted: nothing can be saved; hidden when back online", () => {
    const { unmount } = render(<ConnectionBanner desktop />);
    expect(screen.queryByRole("status")).toBeNull();
    goOffline(true);
    expect(screen.getByRole("status")).toHaveTextContent("Billing and printing keep working on this PC");
    unmount();
    render(<ConnectionBanner desktop={false} />);
    expect(screen.getByRole("status")).toHaveTextContent("cannot be saved until the connection is back");
    goOffline(false);
    expect(screen.queryByRole("status")).toBeNull();
  });
});

describe("touch-size buttons", () => {
  it("small and medium buttons grow to 44 px on touch screens", () => {
    render(<><Button size="sm">Edit</Button><Button>Save</Button></>);
    expect(screen.getByRole("button", { name: "Edit" }).className).toContain("coarse:h-11");
    expect(screen.getByRole("button", { name: "Save" }).className).toContain("coarse:h-11");
  });
});

describe("status footer", () => {
  it("says where RESTORA runs and whether it is connected; desktop links to backups", async () => {
    const { StatusFooter } = await import("@/components/layout/StatusFooter");
    const { unmount } = render(<StatusFooter desktop cloudSync canSeeDevices />);
    expect(screen.getByRole("contentinfo", { name: "Status" })).toHaveTextContent("Connected");
    expect(screen.getByText("RESTORA Desktop, data on this PC")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Backups" })).toHaveAttribute("href", "/settings/backups");
    Object.defineProperty(navigator, "onLine", { configurable: true, get: () => false });
    act(() => { window.dispatchEvent(new Event("offline")); });
    expect(screen.getByRole("status")).toHaveTextContent("No internet: billing works on this PC");
    Object.defineProperty(navigator, "onLine", { configurable: true, get: () => true });
    unmount();
    render(<StatusFooter desktop={false} cloudSync={false} canSeeDevices />);
    expect(screen.getByText("RESTORA online")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Backups" })).toBeNull();
  });
});
