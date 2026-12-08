/**
 * Roadmap G-13: kitchen change signals and the live board stream.
 *
 *  - signals are per outlet and coalesced (several changes in a moment are one "read again");
 *  - the stream says "ready" on connect, "change" on a signal for its outlet only, and stops cleanly when the board
 *    goes away (the open-stream count returns to where it was);
 *  - only people who may see the outlet's tickets can open it;
 *  - the services that change tickets signal: sending an order to the kitchen and moving a ticket.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { systemContext } from "@/server/auth/context";
import { type AccessContext, ForbiddenError } from "@/server/db/scope";
import { KITCHEN_SIGNAL_DELAY_MS, kitchenStream, kitchenStreamCount, onKitchenSignal, signalKitchen } from "@/server/services/kitchenEvents";
import { createMenuItem } from "@/server/services/menu";
import { placeOrder } from "@/server/services/orders";
import { updateKOTStatus } from "@/server/services/kot";

const RUN = Date.now().toString(36);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
let orgId: string, A: string, dosa: string;
const role = (r: string): AccessContext => ({ userId: `${r}-${RUN}`, organizationId: orgId, outletIds: [A], roles: [r], outletRoles: { [A]: [r] }, orgRoles: [], isOrgWide: false, isSuperAdmin: false });

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `KE ${RUN}` } })).id;
  A = (await prisma.outlet.create({ data: { organizationId: orgId, code: `KE${RUN}`, name: "Live" } })).id;
  dosa = (await createMenuItem(systemContext(orgId, [A]), { name: `Dosa ${RUN}`, price: 100, taxPct: 5 })).id;
});
afterAll(async () => { await prisma.$disconnect(); });

/** Reads what the stream has sent so far (until it pauses); one read stays pending between calls, so nothing is lost. */
function streamText(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader();
  const dec = new TextDecoder();
  let pending: Promise<ReadableStreamReadResult<Uint8Array>> | null = null;
  return {
    async some(ms = 150): Promise<string> {
      let out = "";
      for (;;) {
        pending ??= reader.read();
        const next = await Promise.race([pending, wait(ms).then(() => null)]);
        if (!next) return out;
        pending = null;
        if (next.done) return out;
        out += dec.decode(next.value);
      }
    },
    async ended(): Promise<boolean> {
      pending ??= reader.read();
      const r = await pending;
      pending = null;
      return r.done;
    },
  };
}

describe("kitchen signals", () => {
  it("are per outlet and coalesced", async () => {
    const heard: string[] = [];
    const offA = onKitchenSignal(`a-${RUN}`, () => heard.push("a"));
    const offB = onKitchenSignal(`b-${RUN}`, () => heard.push("b"));
    signalKitchen(`a-${RUN}`);
    signalKitchen(`a-${RUN}`);
    signalKitchen(`a-${RUN}`);
    signalKitchen(`b-${RUN}`);
    signalKitchen(null);
    expect(heard).toEqual([]);
    await wait(KITCHEN_SIGNAL_DELAY_MS + 100);
    expect(heard.sort()).toEqual(["a", "b"]);
    offA();
    offB();
    signalKitchen(`a-${RUN}`);
    await wait(KITCHEN_SIGNAL_DELAY_MS + 100);
    expect(heard).toHaveLength(2);
  });
});

describe("the live board stream", () => {
  it("ready on connect, change on its outlet's signal only, and a clean stop when the board goes away", async () => {
    const before = kitchenStreamCount();
    const abort = new AbortController();
    const res = kitchenStream(role("KITCHEN"), A, abort.signal);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/^text\/event-stream/);
    expect(res.headers.get("cache-control")).toContain("no-transform");
    expect(kitchenStreamCount()).toBe(before + 1);
    const s = streamText(res.body!);
    expect(await s.some()).toContain("event: ready");
    signalKitchen(`elsewhere-${RUN}`);
    signalKitchen(A);
    expect(await s.some(KITCHEN_SIGNAL_DELAY_MS + 200)).toBe("event: change\ndata: {}\n\n");
    abort.abort();
    expect(await s.ended()).toBe(true);
    expect(kitchenStreamCount()).toBe(before);
  });

  it("ends on its own after its lifetime (the browser reconnects and the session is checked again), with heartbeats meanwhile", async () => {
    const res = kitchenStream(role("KITCHEN"), A, new AbortController().signal, { heartbeatMs: 40, maxMs: 200 });
    const text = await streamText(res.body!).some(400);
    expect(text).toContain(": keep-alive");
    expect(text).toMatch(/event: bye\ndata: \{\}\n\n$/);
  });

  it("only for people who may see the outlet's tickets", () => {
    expect(() => kitchenStream(role("CASHIER"), A, new AbortController().signal)).toThrow(ForbiddenError);
    const outsider: AccessContext = { ...role("KITCHEN"), outletIds: [], outletRoles: {} };
    expect(() => kitchenStream(outsider, A, new AbortController().signal)).toThrow();
  });
});

describe("services signal the boards", () => {
  it("sending an order to the kitchen, then moving its ticket", async () => {
    let heard = 0;
    const off = onKitchenSignal(A, () => heard++);
    const order = await placeOrder(systemContext(orgId, [A]), { outletId: A, channel: "TAKEAWAY", submit: true, items: [{ menuItemId: dosa, qty: 1 }] });
    await wait(KITCHEN_SIGNAL_DELAY_MS + 150);
    expect(heard).toBe(1);
    const kot = await prisma.kot.findFirstOrThrow({ where: { orderId: order.id } });
    await updateKOTStatus(role("KITCHEN"), kot.id, "ACCEPTED");
    await wait(KITCHEN_SIGNAL_DELAY_MS + 150);
    expect(heard).toBe(2);
    off();
  });
});
