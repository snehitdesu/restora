/**
 * Kitchen change signals (roadmap G-13): tell open kitchen boards "something changed at this outlet, read again", so a
 * new ticket or a status change shows in about a second instead of on the next poll.
 *
 *  - A signal carries only the outlet id, never ticket data: each board re-reads through the normal API (GET
 *    /api/kitchen/kots) with its own session and permissions.
 *  - Signals are coalesced per outlet and sent KITCHEN_SIGNAL_DELAY_MS after the first one. The services signal from
 *    inside their transactions, so the delay also lets the change commit before the boards read it; a board that reads
 *    too early only makes one extra request, and the board's safety poll covers anything missed.
 *  - Scope: one server process (the desktop app, a single cloud instance). With several cloud instances a change made on
 *    another instance is picked up by the safety poll (KitchenScreen LIVE_SAFETY_POLL_SEC), so nothing is lost.
 *  - The bus lives on globalThis: route bundles that load this module separately still share one bus.
 */
import { EventEmitter } from "node:events";
import { type AccessContext, assertOutletAccess } from "@/server/db/scope";
import { assertCan } from "@/server/auth/rbac";

export const KITCHEN_SIGNAL_DELAY_MS = 250;
/** Open board streams one process serves at most; beyond it a board keeps polling (answer 503). */
export const MAX_KITCHEN_STREAMS = 500;
export const STREAM_HEARTBEAT_MS = 25_000;
/** A stream ends after this long and the browser reconnects, which checks the session again. */
export const STREAM_MAX_MS = 10 * 60_000;

type State = { bus: EventEmitter; pending: Map<string, ReturnType<typeof setTimeout>>; streams: number };
const KEY = Symbol.for("restora.kitchenEvents");
function state(): State {
  const g = globalThis as unknown as Record<symbol, State | undefined>;
  if (!g[KEY]) {
    const bus = new EventEmitter();
    bus.setMaxListeners(0);
    g[KEY] = { bus, pending: new Map(), streams: 0 };
  }
  return g[KEY]!;
}

/** Something about this outlet's kitchen tickets changed (coalesced; safe to call inside a transaction). */
export function signalKitchen(outletId: string | null | undefined): void {
  if (!outletId) return;
  const s = state();
  if (s.pending.has(outletId)) return;
  const t = setTimeout(() => {
    s.pending.delete(outletId);
    s.bus.emit(outletId);
  }, KITCHEN_SIGNAL_DELAY_MS);
  (t as { unref?: () => void }).unref?.();
  s.pending.set(outletId, t);
}

/** Listen for an outlet's signals; returns the function that stops listening. */
export function onKitchenSignal(outletId: string, fn: () => void): () => void {
  const s = state();
  s.bus.on(outletId, fn);
  return () => {
    s.bus.off(outletId, fn);
  };
}

export const kitchenStreamCount = () => state().streams;

const SSE_HEADERS = {
  "Content-Type": "text/event-stream; charset=utf-8",
  // no-transform keeps compression (and any proxy) from holding the events back.
  "Cache-Control": "no-cache, no-transform",
  Connection: "keep-alive",
  "X-Accel-Buffering": "no",
};

/**
 * GET /api/kitchen/stream?outletId: a server-sent event stream for one outlet's kitchen boards (kot.view there). Sends
 * `ready` on connect (the board reads once: it may have missed changes while disconnected), `change` on each signal, a
 * comment every STREAM_HEARTBEAT_MS so proxies keep it open, and ends after STREAM_MAX_MS (`bye`).
 */
export function kitchenStream(ctx: AccessContext, outletId: string, signal: AbortSignal, opts: { heartbeatMs?: number; maxMs?: number } = {}): Response {
  assertOutletAccess(ctx, outletId);
  assertCan(ctx, "kot.view", outletId);
  const s = state();
  if (s.streams >= MAX_KITCHEN_STREAMS) {
    return new Response(JSON.stringify({ ok: false, error: { code: "Busy", message: "Too many live kitchen boards on this server; this board keeps checking on its own" } }), { status: 503, headers: { "Content-Type": "application/json", "Retry-After": "60" } });
  }
  s.streams++;
  const enc = new TextEncoder();
  let finish = () => {};
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      let done = false;
      const send = (text: string) => {
        if (done) return;
        try {
          controller.enqueue(enc.encode(text));
        } catch {
          finish();
        }
      };
      const off = onKitchenSignal(outletId, () => send("event: change\ndata: {}\n\n"));
      const beat = setInterval(() => send(": keep-alive\n\n"), opts.heartbeatMs ?? STREAM_HEARTBEAT_MS);
      const stop = setTimeout(() => {
        send("event: bye\ndata: {}\n\n");
        finish();
      }, opts.maxMs ?? STREAM_MAX_MS);
      finish = () => {
        if (done) return;
        done = true;
        off();
        clearInterval(beat);
        clearTimeout(stop);
        s.streams = Math.max(0, s.streams - 1);
        try {
          controller.close();
        } catch {
          /* already closed by the reader */
        }
      };
      if (signal.aborted) return finish();
      signal.addEventListener("abort", () => finish(), { once: true });
      send("retry: 5000\n\nevent: ready\ndata: {}\n\n");
    },
    cancel() {
      finish();
    },
  });
  return new Response(body, { status: 200, headers: SSE_HEADERS });
}
