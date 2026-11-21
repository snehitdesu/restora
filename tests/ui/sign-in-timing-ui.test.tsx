// @vitest-environment jsdom
/**
 * Counter auto-lock (features/pos/autoLock.ts, CounterAutoLock) and the Owner's "Sign-in and counter lock" card.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { autoLockDue, AUTO_LOCK_CHECK_MS } from "@/features/pos/autoLock";
import { CounterAutoLock } from "@/features/pos/components/CounterAutoLock";
import { SignInTimingCard, durationLabel, SIGN_IN_TIMING_PATH, type SignInTimingView } from "@/features/backoffice/signInTiming";
import { fail, installFetch, posts, renderAs, setValue, state, teardown } from "./harness";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }), usePathname: () => "/settings/organization" }));
beforeEach(installFetch);
afterEach(() => { vi.useRealTimers(); teardown(); });

const MIN = 60_000;

describe("autoLockDue (pure)", () => {
  it("locks once the chosen time has passed with no input", () => {
    expect(autoLockDue({ minutes: 5, lastInputAt: 0, busy: false }, 5 * MIN - 1)).toBe(false);
    expect(autoLockDue({ minutes: 5, lastInputAt: 0, busy: false }, 5 * MIN)).toBe(true);
  });
  it("never when the Owner chose Never, and never mid-bill", () => {
    expect(autoLockDue({ minutes: null, lastInputAt: 0, busy: false }, 999 * MIN)).toBe(false);
    expect(autoLockDue({ minutes: 5, lastInputAt: 0, busy: true }, 999 * MIN)).toBe(false);
  });
});

describe("CounterAutoLock", () => {
  const terminal = (autoLockMinutes: number | null) => ({ terminal: { id: "t1", name: "Counter 1", outletId: "o1", autoLockMinutes } });
  const lockCalls = () => posts().filter((c) => c.path === "/api/auth/pin/lock");

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    state.routes["POST /api/auth/pin/lock"] = () => ({ locked: true });
  });

  async function mount(busy: boolean) {
    const r = render(<CounterAutoLock busy={busy} lockPath="#locked" />);
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    return r;
  }

  it("an enrolled counter set to 2 minutes locks after 2 minutes without input, through the Lock path", async () => {
    state.routes["GET /api/auth/pin/terminal"] = () => terminal(2);
    await mount(false);
    await act(async () => { vi.advanceTimersByTime(2 * MIN - AUTO_LOCK_CHECK_MS); });
    expect(lockCalls()).toHaveLength(0);
    await act(async () => { vi.advanceTimersByTime(2 * AUTO_LOCK_CHECK_MS); });
    await waitFor(() => expect(lockCalls()).toHaveLength(1));
    // A background check: it does not keep an idle session alive.
    expect(state.calls.find((c) => c.path === "/api/auth/pin/terminal")!.headers["x-aharos-background"]).toBe("1");
  });

  it("a tap restarts the count", async () => {
    state.routes["GET /api/auth/pin/terminal"] = () => terminal(2);
    await mount(false);
    await act(async () => { vi.advanceTimersByTime(90_000); });
    fireEvent.pointerDown(window);
    await act(async () => { vi.advanceTimersByTime(90_000); });
    expect(lockCalls()).toHaveLength(0);
    await act(async () => { vi.advanceTimersByTime(40_000); });
    await waitFor(() => expect(lockCalls()).toHaveLength(1));
  });

  it("never locks while a bill is being entered, and restarts the count when it is done", async () => {
    state.routes["GET /api/auth/pin/terminal"] = () => terminal(2);
    const r = await mount(true);
    await act(async () => { vi.advanceTimersByTime(30 * MIN); });
    expect(lockCalls()).toHaveLength(0);
    r.rerender(<CounterAutoLock busy={false} lockPath="#locked" />);
    await act(async () => { vi.advanceTimersByTime(MIN); });
    expect(lockCalls()).toHaveLength(0);
    await act(async () => { vi.advanceTimersByTime(MIN + AUTO_LOCK_CHECK_MS); });
    await waitFor(() => expect(lockCalls()).toHaveLength(1));
  });

  it("Never: an enrolled counter does not lock by itself", async () => {
    state.routes["GET /api/auth/pin/terminal"] = () => terminal(null);
    await mount(false);
    await act(async () => { vi.advanceTimersByTime(12 * 60 * MIN); });
    expect(lockCalls()).toHaveLength(0);
  });

  it("a browser that is not a counter never locks", async () => {
    state.routes["GET /api/auth/pin/terminal"] = () => ({ terminal: null });
    await mount(false);
    await act(async () => { vi.advanceTimersByTime(12 * 60 * MIN); });
    expect(lockCalls()).toHaveLength(0);
  });
});

describe("SignInTimingCard", () => {
  const view = (over: Partial<SignInTimingView> = {}): SignInTimingView => ({
    sessionIdleMinutes: null, autoLockMinutes: null, effectiveIdleMinutes: 15, deploymentDefaultIdleMinutes: 15, ceilingIdleMinutes: 720,
    choices: { sessionIdleMinutes: [15, 30, 60, 240, 480, 720], autoLockMinutes: [2, 5, 10, 30] }, ...over,
  });

  it("labels durations the way people say them", () => {
    expect([15, 30, 60, 240, 720, 2].map(durationLabel)).toEqual(["15 minutes", "30 minutes", "1 hour", "4 hours", "12 hours", "2 minutes"]);
  });

  it("shows the current choices and saves 12 hours with a 5-minute counter lock", async () => {
    state.routes = {
      [`GET ${SIGN_IN_TIMING_PATH}`]: () => view(),
      [`PATCH ${SIGN_IN_TIMING_PATH}`]: (c) => view({ sessionIdleMinutes: c.body.sessionIdleMinutes, autoLockMinutes: c.body.autoLockMinutes, effectiveIdleMinutes: 720 }),
    };
    renderAs(<SignInTimingCard />, ["org.manage"]);
    const idle = await screen.findByLabelText(/^Sign out after no use for/);
    const lock = screen.getByLabelText(/^Lock counters after no use for/);
    expect(idle).toHaveValue("default");
    expect(lock).toHaveValue("never");
    expect(screen.getByRole("option", { name: "Standard (15 minutes)" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Never (lock by hand)" })).toBeInTheDocument();
    const save = screen.getByRole("button", { name: "Save" });
    expect(save).toBeDisabled();
    setValue(idle, "720");
    setValue(lock, "5");
    expect(save).toBeEnabled();
    fireEvent.click(save);
    await waitFor(() => expect(posts().find((c) => c.path === SIGN_IN_TIMING_PATH)?.body).toEqual({ sessionIdleMinutes: 720, autoLockMinutes: 5 }));
    expect(await screen.findByText(/Now: 12 hours/)).toBeInTheDocument();
  });

  it("choosing Standard and Never sends nulls", async () => {
    state.routes = {
      [`GET ${SIGN_IN_TIMING_PATH}`]: () => view({ sessionIdleMinutes: 240, autoLockMinutes: 10, effectiveIdleMinutes: 240 }),
      [`PATCH ${SIGN_IN_TIMING_PATH}`]: () => view(),
    };
    renderAs(<SignInTimingCard />, ["org.manage"]);
    setValue(await screen.findByLabelText(/^Sign out after no use for/), "default");
    setValue(screen.getByLabelText(/^Lock counters after no use for/), "never");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(posts().find((c) => c.path === SIGN_IN_TIMING_PATH)?.body).toEqual({ sessionIdleMinutes: null, autoLockMinutes: null }));
  });

  it("a choice above the deployment's limit says so", async () => {
    state.routes = { [`GET ${SIGN_IN_TIMING_PATH}`]: () => view({ ceilingIdleMinutes: 240 }) };
    renderAs(<SignInTimingCard />, ["org.manage"]);
    expect(await screen.findByRole("option", { name: "12 hours (limited to 4 hours here)" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "4 hours" })).toBeInTheDocument();
  });

  it("a load failure shows the error with Retry, not a blank card", async () => {
    state.routes = { [`GET ${SIGN_IN_TIMING_PATH}`]: () => fail(500, "InternalError", "Database unavailable") };
    renderAs(<SignInTimingCard />, ["org.manage"]);
    expect(await screen.findByRole("button", { name: /retry/i })).toBeInTheDocument();
  });
});
