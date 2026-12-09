/**
 * rc.10 offline billing on a cloud-mode counter (desktop/main/offlineCounter.ts): when it goes offline, what it needs
 * first, the end of the business day, and sending the bills when the internet is back (order, refusals, retries).
 */
import { describe, expect, it } from "vitest";
import { businessDayEnd, FAILURES_TO_GO_OFFLINE, OfflineCounter, SUCCESSES_TO_GO_ONLINE, type OfflineCounterDeps, type Person } from "../../desktop/main/offlineCounter";

const CLOUD = "https://cloud.test";
type Op = { opId: string; payload: { n: number } };

/** A fake cloud + engine. `up` decides whether the cloud answers; `refuse` lists bills the cloud refuses. */
function rig(opts: { person?: Person | null; snapshot?: "ok" | "off" } = {}) {
  const state = {
    up: true, person: opts.person === undefined ? { userId: "u1", name: "Asha" } : opts.person,
    outbox: [] as Op[], halted: null as null | { opId: string; invoiceNumber: string; error: string }, refuse: new Set<number>(), failNetworkOn: new Set<number>(),
    sent: [] as number[], results: [] as Array<{ opId: string; outcome: string }>, statuses: [] as Array<{ pending: number; offlineSince: string | null }>,
    where: "cloud" as "cloud" | "local", notices: [] as string[], states: [] as Array<{ offlineSince: string | null; billUntil: string | null }>, imports: 0,
  };
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    if (!state.up) throw new TypeError("fetch failed");
    if (url.endsWith("/api/health/live")) return new Response("{}", { status: 200 });
    if (url.endsWith("/api/desktop/offline-snapshot")) {
      if (opts.snapshot === "off") return Response.json({ ok: false }, { status: 409 });
      return Response.json({ ok: true, data: { counter: { series: "CT1" }, tables: { outlet: [{ timezone: "Asia/Kolkata" }], outletDayRule: [{ startsAt: "04:00", effectiveFrom: "2026-01-01" }] } } });
    }
    if (url.endsWith("/api/desktop/offline-status")) {
      state.statuses.push(JSON.parse(String(init?.body)));
      return Response.json({ ok: true, data: { recorded: true } });
    }
    if (url.endsWith("/api/desktop/offline-orders")) {
      const p = JSON.parse(String(init?.body)) as { n: number };
      if (state.failNetworkOn.has(p.n)) { state.failNetworkOn.delete(p.n); throw new TypeError("connection reset"); }
      if (state.refuse.has(p.n)) return Response.json({ ok: false, error: { message: `invoice ${p.n} out of order` } }, { status: 409 });
      state.sent.push(p.n);
      return Response.json({ ok: true, data: { outcome: "APPLIED", orderId: `c${p.n}` } });
    }
    return new Response("not found", { status: 404 });
  }) as unknown as typeof fetch;
  const engine = async (body: Record<string, unknown>): Promise<unknown> => {
    switch (body.action) {
      case "import": state.imports++; return { rows: 1 };
      case "session": return { token: "local-session", expiresAt: "2026-12-11T00:00:00Z" };
      case "outbox": {
        const stuck = state.outbox.find((o) => state.halted?.opId === o.opId);
        const items = stuck ? state.outbox.slice(0, state.outbox.indexOf(stuck)) : state.outbox;
        return { items, halted: state.halted, pending: state.outbox.length };
      }
      case "result": {
        state.results.push({ opId: String(body.opId), outcome: String(body.outcome) });
        if (body.outcome === "APPLIED" || body.outcome === "ALREADY") state.outbox = state.outbox.filter((o) => o.opId !== body.opId);
        if (body.outcome === "CONFLICT") state.halted = { opId: String(body.opId), invoiceNumber: `CT1/2627/0000${body.opId}`, error: String(body.error) };
        return { recorded: true };
      }
      case "pending": return { pending: state.outbox.length };
    }
    return null;
  };
  const deps: OfflineCounterDeps = {
    cloudOrigin: CLOUD, stationToken: "t".repeat(64), fetchImpl,
    ensureEngine: async () => "http://127.0.0.1:4100", engine,
    cloudPerson: async () => (state.up ? state.person : null),
    loadPerson: () => state.person, savePerson: (p) => { state.person = p; },
    writeState: (s) => { state.states.push(s); },
    switchToLocal: async () => { state.where = "local"; },
    switchToCloud: async () => { state.where = "cloud"; },
    notify: (m) => { state.notices.push(m); },
    log: { info: () => undefined, warn: () => undefined, error: () => undefined },
    now: () => new Date("2026-12-10T08:00:00Z"), // 13:30 in Kolkata
  };
  return { state, counter: new OfflineCounter(deps) };
}

const ticks = async (c: OfflineCounter, n: number) => { for (let i = 0; i < n; i++) await c.tick(); };

describe("going offline", () => {
  it("only after several failed checks in a row; then the window switches to offline billing, signed in as the same person", async () => {
    const { state, counter } = rig();
    await counter.refreshWhileOnline(true);
    expect(counter.isEnabled).toBe(true);
    state.up = false;
    await ticks(counter, FAILURES_TO_GO_OFFLINE - 1);
    expect(state.where).toBe("cloud");
    await counter.tick();
    expect(state.where).toBe("local");
    expect(counter.isOffline).toBe(true);
    expect(state.notices.at(-1)).toMatch(/Signed in as Asha/);
    // Billing stops at the next 04:00 business-day start in Kolkata: 2026-12-11 04:00 IST = 2026-12-10T22:30Z.
    expect(state.states.at(-1)).toEqual({ offlineSince: "2026-12-10T08:00:00.000Z", billUntil: "2026-12-10T22:30:00.000Z" });
  });

  it("an answer from the cloud, even an error below 500, is not an outage", async () => {
    const { counter } = rig();
    const c = counter as unknown as { d: OfflineCounterDeps };
    c.d.fetchImpl = (async () => new Response("", { status: 401 })) as unknown as typeof fetch;
    expect(await counter.cloudReachable()).toBe(true);
    c.d.fetchImpl = (async () => new Response("", { status: 502 })) as unknown as typeof fetch;
    expect(await counter.cloudReachable()).toBe(false);
  });

  it("without a snapshot (offline billing off) or without a signed-in person, it says why and stays put", async () => {
    const off = rig({ snapshot: "off" });
    await off.counter.refreshWhileOnline(true);
    expect(off.counter.isEnabled).toBe(false);
    off.state.up = false;
    await ticks(off.counter, FAILURES_TO_GO_OFFLINE);
    expect(off.state.where).toBe("cloud");
    expect(off.state.notices.at(-1)).toMatch(/not set up on this counter/);

    const nobody = rig({ person: null });
    await nobody.counter.refreshWhileOnline(true);
    nobody.state.up = false;
    await ticks(nobody.counter, FAILURES_TO_GO_OFFLINE);
    expect(nobody.state.where).toBe("cloud");
    expect(nobody.state.notices.at(-1)).toMatch(/needs someone signed in/);
  });
});

describe("back online", () => {
  it("sends every bill in order, reports 0 pending, clears the offline window and returns to the cloud screen", async () => {
    const { state, counter } = rig();
    await counter.refreshWhileOnline(true);
    state.up = false;
    await ticks(counter, FAILURES_TO_GO_OFFLINE);
    state.outbox = [1, 2, 3].map((n) => ({ opId: String(n), payload: { n } }));
    state.up = true;
    await ticks(counter, SUCCESSES_TO_GO_ONLINE);
    expect(state.sent).toEqual([1, 2, 3]);
    expect(state.where).toBe("cloud");
    expect(state.statuses.at(-1)).toEqual({ pending: 0, offlineSince: null });
    expect(state.states.at(-1)).toEqual({ offlineSince: null, billUntil: null });
    expect(state.notices.at(-1)).toMatch(/all offline bills were sent/);
  });

  it("a refused bill halts the ones after it, tells the Owner once, and billing continues online", async () => {
    const { state, counter } = rig();
    await counter.refreshWhileOnline(true);
    state.up = false;
    await ticks(counter, FAILURES_TO_GO_OFFLINE);
    state.outbox = [1, 2, 3].map((n) => ({ opId: String(n), payload: { n } }));
    state.refuse.add(2);
    state.up = true;
    await ticks(counter, SUCCESSES_TO_GO_ONLINE);
    expect(state.sent).toEqual([1]);
    expect(state.where).toBe("cloud");
    expect(state.notices.filter((m) => m.includes("was refused")).length).toBe(1);
    expect(state.statuses.at(-1)?.pending).toBe(2);
    expect(state.statuses.at(-1)?.offlineSince).not.toBeNull(); // the day close keeps waiting for this counter
    await counter.tick();
    expect(state.notices.filter((m) => m.includes("was refused")).length).toBe(1); // not repeated every tick
  });

  it("a connection cut mid-send is a retry: nothing is lost or sent twice", async () => {
    const { state, counter } = rig();
    await counter.refreshWhileOnline(true);
    state.up = false;
    await ticks(counter, FAILURES_TO_GO_OFFLINE);
    state.outbox = [1, 2].map((n) => ({ opId: String(n), payload: { n } }));
    state.failNetworkOn.add(2);
    state.up = true;
    await ticks(counter, SUCCESSES_TO_GO_ONLINE);
    expect(state.sent).toEqual([1]);
    expect(state.where).toBe("local"); // still sending: stays on offline billing a little longer
    await counter.tick();
    expect(state.sent).toEqual([1, 2]);
    expect(state.where).toBe("cloud");
    expect(state.results.filter((r) => r.outcome === "RETRY")).toHaveLength(1);
  });

  it("the update button asks how many bills are still on the counter", async () => {
    const { state, counter } = rig();
    await counter.refreshWhileOnline(true);
    state.outbox = [{ opId: "9", payload: { n: 9 } }];
    expect(await counter.pendingBills()).toBe(1);
  });
});

describe("business day end", () => {
  it("the next start of the business day in the outlet's time zone", () => {
    expect(businessDayEnd(new Date("2026-12-10T08:00:00Z"), "Asia/Kolkata", "00:00").toISOString()).toBe("2026-12-10T18:30:00.000Z");
    expect(businessDayEnd(new Date("2026-12-10T20:00:00Z"), "Asia/Kolkata", "04:00").toISOString()).toBe("2026-12-10T22:30:00.000Z");
    expect(businessDayEnd(new Date("2026-12-10T23:00:00Z"), "Asia/Kolkata", "04:00").toISOString()).toBe("2026-12-11T22:30:00.000Z");
  });
});
