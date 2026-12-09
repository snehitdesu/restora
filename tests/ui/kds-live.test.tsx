// @vitest-environment jsdom
/**
 * Roadmap G-13 on the board: with the live stream the board says "Live" and reads the tickets on each change (and on
 * connect); without it (refused, or no EventSource in the browser) it says it is checking every N seconds and polls as
 * before.
 */
import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { screen, render, waitFor, act } from "@testing-library/react";
import { ToastProvider } from "@/components/ui/Toast";
import { KitchenScreen } from "@/features/kitchen/components/KitchenScreen";
import { state, installFetch, teardown } from "./harness";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }), usePathname: () => "/kitchen" }));

class FakeEventSource {
  static all: FakeEventSource[] = [];
  readyState = 0;
  onerror: (() => void) | null = null;
  private listeners = new Map<string, Array<() => void>>();
  closed = false;
  constructor(public url: string) { FakeEventSource.all.push(this); }
  addEventListener(type: string, fn: () => void) { this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]); }
  emit(type: string) { for (const fn of this.listeners.get(type) ?? []) fn(); }
  fail(closed: boolean) { this.readyState = closed ? 2 : 0; this.onerror?.(); }
  close() { this.closed = true; this.readyState = 2; }
}

beforeEach(() => {
  installFetch();
  FakeEventSource.all = [];
  state.routes = { "GET /api/kitchen/stations": () => [], "GET /api/kitchen/kots": () => [], "GET /api/kitchen/prep-times": () => ({ dishes: [] }) };
});
afterEach(() => {
  teardown();
  vi.unstubAllGlobals();
});
const ticketReads = () => state.calls.filter((c) => c.method === "GET" && c.path === "/api/kitchen/kots").length;

describe("live kitchen board", () => {
  it("opens the outlet's stream, says Live, and reads the tickets on connect and on each change", async () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    render(<ToastProvider><KitchenScreen outletId="out 1" canUpdate /></ToastProvider>);
    await waitFor(() => expect(ticketReads()).toBe(1));
    const es = FakeEventSource.all[0];
    expect(es.url).toBe("/api/kitchen/stream?outletId=out%201");
    expect(screen.getByTestId("kds-live")).toHaveTextContent("Checking every 5s");
    act(() => es.emit("ready"));
    expect(screen.getByTestId("kds-live")).toHaveTextContent("Live");
    await waitFor(() => expect(ticketReads()).toBe(2));
    act(() => es.emit("change"));
    await waitFor(() => expect(ticketReads()).toBe(3));
    // A dropped connection: the browser retries by itself; the board says it is checking meanwhile.
    act(() => es.fail(false));
    expect(screen.getByTestId("kds-live")).toHaveTextContent("Checking every 5s");
    expect(es.closed).toBe(false);
    // A refusal closes it for good: the board keeps polling and tries the stream again later.
    act(() => es.fail(true));
    expect(es.closed).toBe(true);
  });

  it("without EventSource the board polls as before", async () => {
    vi.stubGlobal("EventSource", undefined);
    render(<ToastProvider><KitchenScreen outletId="out1" canUpdate /></ToastProvider>);
    await waitFor(() => expect(ticketReads()).toBe(1));
    expect(screen.getByTestId("kds-live")).toHaveTextContent("Checking every 5s");
  });
});
