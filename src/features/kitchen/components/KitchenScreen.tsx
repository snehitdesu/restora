"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError, describeError } from "@/lib/api/client";
import { createPoller, type Poller } from "@/lib/polling";
import { playChime } from "@/lib/sound";
import { SoundToggle } from "@/components/ui/SoundToggle";
import { KDS_COLUMNS, NO_EXPECTATIONS, expectationsFrom, groupTickets, isJustIn, lateSummary, newlyLate, trackArrivals, type Arrivals, type KdsTicket, type PrepExpectations } from "@/features/kitchen/kds";
import type { KOTStatus } from "@/constants/enums";
import { TicketCard } from "@/features/kitchen/components/TicketCard";
import { BACKGROUND_HEADER } from "@/constants/auth";
import { LoadingState, ErrorState } from "@/components/ui/States";
import { Button } from "@/components/ui/Button";
import { formatElapsed } from "@/lib/format";
import { useToast } from "@/components/ui/Toast";

type Station = { id: string; name: string; kind: string };
const INTERVALS = [5, 10, 20, 30];
/** While the live stream is connected the poll is only a safety net (another server instance, a missed signal). */
export const LIVE_SAFETY_POLL_SEC = 15;
/** After the server refuses or ends the stream for good, try it again this much later; polling carries on meanwhile. */
const STREAM_RETRY_MS = 60_000;

/**
 * Kitchen display. Transport (roadmap G-13): a server-sent event stream (GET /api/kitchen/stream) says when something
 * changed at the outlet, and the board then reads the tickets through createPoller (no overlapping requests, pauses while
 * the tab is hidden, refreshes on return and after every action). While the stream is live the poll slows to a safety
 * net (LIVE_SAFETY_POLL_SEC); without it (old browser, refused, disconnected) the board polls at the chosen interval as
 * before. Station filtering is applied by the server (GET /api/kitchen/kots?stationId=…), which also enforces kot.view.
 */
/** Lane top strip: burnt-orange for new tickets, amber while cooking, green when ready to serve. */
const LANE_ACCENT: Record<"new" | "progress" | "ready", string> = { new: "bg-brand-500", progress: "bg-warn-500", ready: "bg-ok-500" };

export function KitchenScreen({ outletId, canUpdate }: { outletId: string; canUpdate: boolean }) {
  const toast = useToast();
  const [stations, setStations] = useState<Station[]>([]);
  const [stationId, setStationId] = useState<string>("all");
  const [intervalSec, setIntervalSec] = useState(5);
  const [tickets, setTickets] = useState<KdsTicket[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [lastUpdated, setLastUpdated] = useState<number | null>(null);
  const [pending, setPending] = useState<Set<string>>(new Set());
  const [now, setNow] = useState(() => Date.now());
  const [expectations, setExpectations] = useState<PrepExpectations>(NO_EXPECTATIONS);
  // Which tickets arrived while the board was open (highlighted as just in; presentation only).
  const [arrivals, setArrivals] = useState<Arrivals | null>(null);
  const poller = useRef<Poller | null>(null);
  /** Tickets this board has already shown: a NEW ticket not in it chimes (UX fix list 2026-11-25). */
  const seenIds = useRef<Set<string> | null>(null);
  /** Tickets this board already knows are late: a ticket that turns late sounds the late chime once (roadmap G-12). */
  const lateIds = useRef<Set<string> | null>(null);
  /** Late tickets the kitchen has already told a manager about (this board, this session). */
  const [told, setTold] = useState<Set<string>>(new Set());
  /** The live stream is connected: changes arrive as they happen. */
  const [live, setLive] = useState(false);
  /** Tickets still to cook per station (UX plan §5), read with every board update. */
  const [counts, setCounts] = useState<{ total: number; byStation: Record<string, number> } | null>(null);

  useEffect(() => {
    api<Station[]>("/api/kitchen/stations", { query: { outletId } }).then(setStations).catch(() => setStations([]));
  }, [outletId]);

  // What each dish usually takes at this outlet (measured from the last two weeks of tickets). If it cannot be loaded the
  // board falls back to the fixed 10 / 20 minute lines; it never blocks the kitchen.
  useEffect(() => {
    let alive = true;
    const load = () =>
      api<{ dishes: Array<{ menuItemId: string | null; name: string; medianMinutes: number; reliable: boolean }> }>("/api/kitchen/prep-times", { query: { outletId, days: 14 }, headers: { [BACKGROUND_HEADER]: "1" } })
        .then((r) => alive && setExpectations(expectationsFrom(r.dishes)))
        .catch(() => undefined);
    void load();
    const t = setInterval(load, 10 * 60_000);
    return () => { alive = false; clearInterval(t); };
  }, [outletId]);

  useEffect(() => {
    setTickets(null);
    setArrivals(null); // another station's board starts again: what is on it now is not "just in"
    seenIds.current = null;
    lateIds.current = null; // another station's board learns its late tickets silently
    const p = createPoller<KdsTicket[]>({
      intervalMs: intervalSec * 1000,
      // Background for everyone; the server alone grants the kitchen-display idle exemption (kitchen-only accounts).
      fetch: (signal) => api<KdsTicket[]>("/api/kitchen/kots", { query: { outletId, stationId: stationId === "all" ? undefined : stationId }, signal, headers: { [BACKGROUND_HEADER]: "1" } }),
      onData: (data) => {
        const seen = seenIds.current;
        if (seen && data.some((t) => t.status === "NEW" && !seen.has(t.id))) playChime("newTicket");
        seenIds.current = new Set([...(seen ?? []), ...data.map((t) => t.id)]);
        setTickets(data);
        setArrivals((prev) => trackArrivals(prev, data, Date.now()));
        setError(null);
        setLastUpdated(Date.now());
        void api<{ total: number; byStation: Record<string, number> }>("/api/kitchen/station-counts", { query: { outletId }, headers: { [BACKGROUND_HEADER]: "1" } }).then(setCounts).catch(() => undefined);
      },
      onError: (e) => setError(e),
    });
    poller.current = p;
    p.start();
    return () => p.stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- interval changes are applied below without restarting
  }, [outletId, stationId]);

  // Live updates: each "change" (and each reconnect, which may have missed some) reads the board again.
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.EventSource !== "function") return;
    let source: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let stopped = false;
    const open = () => {
      source = new EventSource(`/api/kitchen/stream?outletId=${encodeURIComponent(outletId)}`);
      source.addEventListener("ready", () => {
        setLive(true);
        void poller.current?.refresh();
      });
      source.addEventListener("change", () => void poller.current?.refresh());
      source.onerror = () => {
        setLive(false);
        // The browser reconnects by itself after a dropped connection; a refusal (401, 403, 503) closes it for good.
        if (source?.readyState === 2 /* CLOSED */) {
          source.close();
          if (!stopped) retry = setTimeout(open, STREAM_RETRY_MS);
        }
      };
    };
    open();
    return () => {
      stopped = true;
      source?.close();
      if (retry) clearTimeout(retry);
      setLive(false);
    };
  }, [outletId]);
  // A board on the live stream polls only as a safety net; otherwise at the chosen interval.
  useEffect(() => poller.current?.setInterval((live ? Math.max(intervalSec, LIVE_SAFETY_POLL_SEC) : intervalSec) * 1000), [intervalSec, live, outletId, stationId]);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 15_000); // ticket age display only
    return () => clearInterval(t);
  }, []);

  const columns = useMemo(() => groupTickets(tickets ?? []), [tickets]);
  const lateness = useMemo(() => lateSummary(tickets ?? [], now, expectations), [tickets, now, expectations]);

  // New measured times can move several tickets past their late line at once: learn them silently, as on opening.
  useEffect(() => {
    lateIds.current = null;
  }, [expectations]);
  // One late chime per look, however many tickets turned late since the last one.
  useEffect(() => {
    if (tickets === null) return;
    const r = newlyLate(lateIds.current, tickets, now, expectations);
    lateIds.current = r.announced;
    if (r.fresh.length > 0) playChime("lateTicket");
  }, [tickets, now, expectations]);

  async function toggleItem(ticket: KdsTicket, itemId: string, done: boolean) {
    if (pending.has(ticket.id)) return;
    setPending((s) => new Set(s).add(ticket.id));
    try {
      await api(`/api/kitchen/kots/${ticket.id}/items/${itemId}/done`, { method: "POST", body: { done } });
    } catch (e) {
      if (e instanceof ApiError && e.kind === "unauthorized") window.location.href = "/login?next=/kitchen";
      toast.show(`KOT ${ticket.number}: ${describeError(e)}`, "bad");
    } finally {
      await poller.current?.refresh(); // the server decides when the last dish makes the ticket ready
      setPending((s) => {
        const n = new Set(s);
        n.delete(ticket.id);
        return n;
      });
    }
  }

  async function tellManager(ticket: KdsTicket) {
    if (pending.has(ticket.id)) return;
    setPending((s) => new Set(s).add(ticket.id));
    try {
      await api(`/api/kitchen/kots/${ticket.id}/late-alert`, { method: "POST" });
      setTold((s) => new Set(s).add(ticket.id));
      toast.show(`KOT ${ticket.number}: the manager has been told`, "ok");
    } catch (e) {
      if (e instanceof ApiError && e.kind === "unauthorized") window.location.href = "/login?next=/kitchen";
      toast.show(`KOT ${ticket.number}: ${describeError(e)}`, "bad");
    } finally {
      setPending((s) => {
        const n = new Set(s);
        n.delete(ticket.id);
        return n;
      });
    }
  }

  async function act(ticket: KdsTicket, to: KOTStatus) {
    if (pending.has(ticket.id)) return;
    setPending((s) => new Set(s).add(ticket.id));
    try {
      await api(`/api/kitchen/kots/${ticket.id}/status`, { method: "POST", body: { status: to } });
      await poller.current?.refresh(); // show the server's state, not an assumed one
    } catch (e) {
      if (e instanceof ApiError && e.kind === "unauthorized") window.location.href = "/login?next=/kitchen";
      toast.show(`KOT ${ticket.number}: ${describeError(e)}`, "bad");
      await poller.current?.refresh();
    } finally {
      setPending((s) => {
        const n = new Set(s);
        n.delete(ticket.id);
        return n;
      });
    }
  }

  const stale = error !== null && tickets !== null;
  const justIn = (tickets ?? []).filter((t) => isJustIn(arrivals, t, now)).length;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-3 border-b border-ink-200 bg-paper px-3 py-2">
        {/* UX plan §5: one button per station with what is still to cook there, so a cook can stay on their own station. */}
        <div role="group" aria-label="Stations" className="flex max-w-full gap-1 overflow-x-auto">
          {[{ id: "all", name: "All stations" }, ...stations].map((s) => {
            const n = s.id === "all" ? counts?.total : counts ? counts.byStation[s.id] ?? 0 : undefined;
            return (
              <button key={s.id} type="button" aria-pressed={stationId === s.id} onClick={() => setStationId(s.id)}
                className={`inline-flex h-10 shrink-0 items-center gap-1.5 rounded-lg px-3 text-sm font-semibold outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500 ${stationId === s.id ? "bg-ink-900 text-paper" : "bg-ink-100 text-ink-800 hover:bg-ink-200"}`}>
                {s.name}
                {n !== undefined && <span data-testid={`station-count-${s.id}`} className={`rounded-full px-1.5 text-xs tabular-nums ${stationId === s.id ? "bg-paper/20" : "bg-paper"}`}>{n}<span className="sr-only"> to cook</span></span>}
              </button>
            );
          })}
        </div>
        <SoundToggle />
        <label className="flex items-center gap-2 text-sm">
          Refresh
          <select id="kds-refresh" name="refresh" value={intervalSec} onChange={(e) => setIntervalSec(Number(e.target.value))} className="h-10 rounded-lg border border-ink-200 bg-ink-100 px-2.5 text-sm text-ink-900 focus:bg-paper">
            {INTERVALS.map((s) => (
              <option key={s} value={s}>every {s}s</option>
            ))}
          </select>
        </label>
        {(lateness.late > 0 || lateness.due > 0) && (
          <p role="status" aria-live="polite" data-testid="kds-late-banner" className={`rounded-md px-2.5 py-1 text-sm font-bold ${lateness.late > 0 ? "bg-bad-500 text-white" : "bg-warn-50 text-warn-700"}`}>
            {lateness.late > 0 ? `${lateness.late} ${lateness.late === 1 ? "ticket is" : "tickets are"} running late` : null}
            {lateness.late > 0 && lateness.due > 0 ? " · " : null}
            {lateness.due > 0 ? `${lateness.due} at their usual time` : null}
          </p>
        )}
        {justIn > 0 && (
          <p role="status" aria-live="polite" data-testid="kds-just-in" className="rounded-md bg-action-brand px-2.5 py-1 text-sm font-bold text-white">
            {justIn} new {justIn === 1 ? "ticket" : "tickets"} just in
          </p>
        )}
        <p data-testid="kds-live" data-live={live ? "true" : "false"} className={`ml-auto inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-xs font-semibold ${live ? "bg-ok-50 text-ok-700" : "bg-ink-100 text-ink-600"}`}>
          <span aria-hidden className={`h-2 w-2 rounded-full ${live ? "bg-ok-500" : "bg-ink-400"}`} />
          {live ? "Live" : `Checking every ${intervalSec}s`}
        </p>
        <p className="text-xs text-ink-500" aria-live="polite">
          {lastUpdated ? `${stale ? "Last updated" : "Updated"} ${new Date(lastUpdated).toLocaleTimeString()}` : "Connecting…"}
        </p>
      </div>
      {/* Seen from across the kitchen: a board that cannot reach the server says so in full, and when it last could. */}
      {stale && (
        <div role="alert" data-testid="kds-connection-lost" className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b-2 border-bad-500 bg-bad-50 px-3 py-2 text-sm text-bad-700">
          <span className="font-bold uppercase tracking-wide">Connection lost</span>
          <span>
            These tickets may be out of date{lastUpdated ? ` (last updated ${formatElapsed(new Date(lastUpdated), now)} ago)` : ""}. New orders will not appear until it is back. Retrying every {intervalSec}s. {describeError(error)}
          </span>
          <Button size="sm" variant="secondary" className="ml-auto" onClick={() => void poller.current?.refresh()}>Retry now</Button>
        </div>
      )}

      {tickets === null ? (
        error ? <ErrorState error={error} onRetry={() => void poller.current?.refresh()} /> : <LoadingState label="Loading tickets…" />
      ) : (
        <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 overflow-hidden p-4 md:grid-cols-3">
          {KDS_COLUMNS.map((col) => (
            // Owner spec: three distinct vertical swimlanes. A recessed lane, a coloured top strip and a large count.
            <section key={col.id} aria-labelledby={`col-${col.id}`} data-lane={col.id} className="flex min-h-0 flex-col overflow-hidden rounded-2xl bg-ink-100 shadow-[inset_0_1px_3px_rgba(28,22,18,0.06)]">
              <div aria-hidden className={`h-1.5 shrink-0 ${LANE_ACCENT[col.id]}`} />
              <h2 id={`col-${col.id}`} className="flex items-center justify-between px-4 py-3 text-base font-extrabold uppercase tracking-[0.08em] text-ink-900">
                {col.title}
                <span className="inline-flex h-8 min-w-8 items-center justify-center rounded-full bg-paper px-2.5 text-base font-extrabold shadow-card">{columns[col.id].length}</span>
              </h2>
              <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 pb-3">
                {columns[col.id].length === 0 ? (
                  <p className="mx-1 rounded-xl border-2 border-dashed border-ink-300 p-6 text-center text-sm font-medium text-ink-500">No tickets</p>
                ) : (
                  columns[col.id].map((t) => <TicketCard key={t.id} ticket={t} now={now} expectations={expectations} pending={pending.has(t.id)} canUpdate={canUpdate} justIn={isJustIn(arrivals, t, now)} onAction={(to) => void act(t, to)} onTellManager={() => void tellManager(t)} managerTold={told.has(t.id)} onToggleItem={(itemId, done) => void toggleItem(t, itemId, done)} />)
                )}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
