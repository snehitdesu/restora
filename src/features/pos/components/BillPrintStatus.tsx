"use client";

import { useEffect, useRef, useState } from "react";
import { api, describeError } from "@/lib/api/client";
import { Button } from "@/components/ui/Button";
import { PrintBillNow } from "@/features/billing/PrintBillNow";

type PrinterRow = { id: string; name: string; role: string; active: boolean; autoReceipt: boolean };
type JobRow = { id: string; kind: string; status: string; lastError: string | null; printerId: string; sourceType: string | null; sourceId: string | null; reprintOfId: string | null };

const POLL_MS = 1_500;
/** The desktop print agent claims a job within ~1.5 s; after this long with no job, say so instead of waiting silently. */
const GIVE_UP_MS = 30_000;

type State =
  | { kind: "loading" }
  | { kind: "manual" }
  | { kind: "silent" }
  | { kind: "waiting"; printer: string }
  | { kind: "sent"; printer: string; simulated: boolean }
  | { kind: "failed"; printer: string; jobId: string; error: string }
  | { kind: "missing"; printer: string };

const billHref = (orderId: string, print: boolean) => `/pos/bill/${orderId}${print ? "?print=1&back=pos" : ""}`;

/**
 * What happened to the bill after "Paid in full" (Owner, 2026-11-19: the bill prints by itself like the KOT).
 *
 * - The outlet has a bill printer with automatic printing: the server queued the bill when the payment settled; this
 *   follows THAT job and says what is known — sent to the printer (Windows accepted it; paper is not confirmed),
 *   failed (with the reason and a Retry), or not picked up (RESTORA Desktop not running on the printer PC?).
 * - No automatic bill printer: one "Print bill" button opens the print dialog straight away and returns to the POS.
 * Never claims paper came out: a printer cannot report that.
 */
export function BillPrintStatus({ orderId, outletId }: { orderId: string; outletId: string }) {
  const [state, setState] = useState<State>({ kind: "loading" });
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState<string | null>(null);
  const started = useRef(Date.now());

  useEffect(() => {
    let stop = false;
    let timer: number | undefined;
    const run = async () => {
      let printers: PrinterRow[];
      try {
        printers = await api<PrinterRow[]>(`/api/print/printers?outletId=${encodeURIComponent(outletId)}`);
      } catch {
        if (!stop) setState({ kind: "manual" });
        return;
      }
      // Anything unexpected from the server: fall back to the one-click print, never to a broken dialog.
      const receipt = Array.isArray(printers) ? printers.filter((p) => p.active && (p.role === "RECEIPT" || p.role === "BOTH")) : [];
      const auto = receipt.filter((p) => p.autoReceipt);
      if (!auto.length) {
        // A bill printer without automatic printing: one tap prints silently on it; no printer at all: the browser.
        if (!stop) setState({ kind: receipt.length ? "silent" : "manual" });
        return;
      }
      const names = new Map(auto.map((p) => [p.id, p.name]));
      const first = auto[0].name;
      if (!stop) setState({ kind: "waiting", printer: first });
      const poll = async () => {
        if (stop) return;
        try {
          const jobs = await api<JobRow[]>(`/api/print/jobs?outletId=${encodeURIComponent(outletId)}&orderId=${encodeURIComponent(orderId)}&take=20`);
          const job = Array.isArray(jobs) ? jobs.find((j) => j.kind === "RECEIPT" && !j.reprintOfId && names.has(j.printerId)) : undefined;
          if (job) {
            const printer = names.get(job.printerId) ?? first;
            if (job.status === "FAILED") return setState({ kind: "failed", printer, jobId: job.id, error: job.lastError ?? "The printer did not take the bill" });
            if (job.status === "SPOOLED" || job.status === "PRINTED" || job.status === "SIMULATED") return setState({ kind: "sent", printer, simulated: job.status === "SIMULATED" });
            setState({ kind: "waiting", printer });
          } else if (Date.now() - started.current > GIVE_UP_MS) {
            return setState({ kind: "missing", printer: first });
          }
        } catch {
          /* keep polling: a lost answer is not a failed print */
        }
        if (!stop) timer = window.setTimeout(poll, POLL_MS);
      };
      void poll();
    };
    void run();
    return () => {
      stop = true;
      window.clearTimeout(timer);
    };
  }, [orderId, outletId]);

  const retry = async (jobId: string, printer: string) => {
    setRetrying(true);
    setRetryError(null);
    try {
      await api(`/api/print/jobs/${jobId}/retry`, { method: "POST" });
      started.current = Date.now();
      setState({ kind: "waiting", printer });
      // Follow the retried job like the first one.
      const follow = async (): Promise<void> => {
        const jobs = await api<JobRow[]>(`/api/print/jobs?outletId=${encodeURIComponent(outletId)}&orderId=${encodeURIComponent(orderId)}&take=20`);
        const job = Array.isArray(jobs) ? jobs.find((j) => j.id === jobId) : undefined;
        if (job?.status === "FAILED") return setState({ kind: "failed", printer, jobId, error: job.lastError ?? "The printer did not take the bill" });
        if (job && ["SPOOLED", "PRINTED", "SIMULATED"].includes(job.status)) return setState({ kind: "sent", printer, simulated: job.status === "SIMULATED" });
        if (Date.now() - started.current > GIVE_UP_MS) return setState({ kind: "missing", printer });
        await new Promise((r) => window.setTimeout(r, POLL_MS));
        return follow();
      };
      await follow();
    } catch (e) {
      setRetryError(describeError(e));
    } finally {
      setRetrying(false);
    }
  };

  const other = (
    <a href={billHref(orderId, false)} className="text-sm font-medium text-brand-700 hover:underline">
      View bill / print another copy
    </a>
  );

  if (state.kind === "loading") return <p className="text-sm text-ink-500">Checking the bill printer…</p>;
  if (state.kind === "silent")
    return (
      <div className="flex flex-col items-center gap-2" data-testid="bill-print-silent">
        <PrintBillNow orderId={orderId} label="Print bill" />
        {other}
      </div>
    );
  if (state.kind === "manual")
    return (
      <div className="flex flex-col items-center gap-2" data-testid="bill-print-manual">
        <a href={billHref(orderId, true)} className="inline-flex h-12 items-center justify-center gap-2 rounded-lg bg-action-brand px-6 text-base font-bold text-white shadow-card hover:bg-action-brand-hover" data-autofocus>
          Print bill
        </a>
        <p className="max-w-xs text-xs text-ink-500">To print bills automatically, set up the bill printer in Settings → Printers.</p>
      </div>
    );
  return (
    <div className="flex flex-col items-center gap-2" data-testid="bill-print-status" data-state={state.kind}>
      {state.kind === "waiting" && <p className="text-sm font-semibold text-ink-700">Printing the bill on {state.printer}…</p>}
      {state.kind === "sent" && (
        <p className="text-sm font-semibold text-ok-700">
          {state.simulated ? `Bill sent to ${state.printer} (a simulated printer: nothing is printed on paper).` : `Bill sent to ${state.printer}.`}
        </p>
      )}
      {state.kind === "failed" && (
        <div role="alert" className="space-y-2 rounded-md border border-bad-500 bg-bad-50 px-3 py-2 text-sm text-bad-700">
          <p className="font-semibold">The bill did not print on {state.printer}.</p>
          <p>{state.error}</p>
          <div className="flex flex-wrap justify-center gap-2">
            <Button size="sm" onClick={() => retry(state.jobId, state.printer)} loading={retrying}>Retry on {state.printer}</Button>
            <a href={billHref(orderId, true)} className="inline-flex h-9 items-center rounded-md border border-ink-300 bg-paper px-3 text-sm font-semibold text-ink-900 hover:bg-ink-50">Print from this screen</a>
            <a href="/settings/printers" className="inline-flex h-9 items-center px-2 text-sm font-semibold text-bad-700 underline">Check the printer settings</a>
          </div>
          {retryError && <p>{retryError}</p>}
        </div>
      )}
      {state.kind === "missing" && (
        <div role="alert" className="space-y-2 rounded-md border border-warn-500 bg-warn-50 px-3 py-2 text-sm text-ink-900">
          <p className="font-semibold">The bill has not reached {state.printer} yet.</p>
          <p>RESTORA Desktop prints it on the PC the printer is connected to: check that it is running there.</p>
          <a href={billHref(orderId, true)} className="inline-flex h-9 items-center rounded-md border border-ink-300 bg-paper px-3 text-sm font-semibold text-ink-900 hover:bg-ink-50">Print from this screen</a>
        </div>
      )}
      {other}
    </div>
  );
}
