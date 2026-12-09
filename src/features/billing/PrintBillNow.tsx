"use client";

/**
 * One-tap bill / receipt print to the outlet's receipt printer (Owner, 2026-11-22: "no preview page, no Windows print
 * dialog"). The bill goes through the same silent print queue as the kitchen ticket (POST /api/print/orders/:id/receipt):
 * on RESTORA Desktop the TM-T88V prints it without any dialog.
 *
 * - First print: once per amount (the server answers "duplicate" for a second tap), then "Print a copy" prints a copy
 *   marked as such, with the reason recorded (the server's reprint rule).
 * - No receipt printer at this outlet: falls back to the bill page, where the browser can print or save a PDF.
 * Never claims paper came out: Windows accepting the job is all a printer can tell.
 */
import { useState } from "react";
import { api, ApiError, describeError } from "@/lib/api/client";
import { Button } from "@/components/ui/Button";

type Job = { status: string; duplicate: boolean; lastError: string | null };

export const NO_PRINTER = "No receipt printer is set up at this outlet";

export function printedMessage(job: Job): string {
  if (job.status === "FAILED") return `Not printed: ${job.lastError ?? "printer unavailable"}. Retry from Settings → Printers.`;
  if (job.status === "SIMULATED") return "Simulated printer: nothing is printed on paper.";
  if (job.status === "PRINTED") return "Printed.";
  return "Sent to the printer.";
}

export function PrintBillNow({ orderId, label = "Print bill", size, fallbackHref }: { orderId: string; label?: string; size?: "sm"; /** Where to go when the outlet has no receipt printer. */ fallbackHref?: string }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [copy, setCopy] = useState(false);
  const [reason, setReason] = useState("Extra copy");

  const send = async (reprint: boolean) => {
    setBusy(true);
    setMsg(null);
    try {
      const job = await api<Job>(`/api/print/orders/${orderId}/receipt`, { method: "POST", body: reprint ? { reprint: true, reason: reason.trim() } : {} });
      if (job.duplicate && !reprint) {
        setCopy(true);
        setMsg("Already printed for this amount.");
      } else {
        setCopy(false);
        setMsg(printedMessage(job));
      }
    } catch (e) {
      if (e instanceof ApiError && e.kind === "validation" && e.message.startsWith(NO_PRINTER)) {
        window.location.assign(fallbackHref ?? `/pos/bill/${orderId}?print=1&back=pos`);
        return;
      }
      setMsg(describeError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <span className="inline-flex flex-col items-end gap-1 print:hidden" data-testid="print-bill-now">
      <span className="inline-flex flex-wrap items-center justify-end gap-2">
        <Button variant="primary" size={size} onClick={() => send(false)} loading={busy && !copy}>{label}</Button>
        {copy && (
          <>
            <input aria-label="Why print a copy" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={120} className="h-9 w-32 rounded-md border border-ink-300 bg-paper px-2 text-sm" />
            <Button size={size} onClick={() => send(true)} disabled={reason.trim().length < 3} loading={busy && copy}>Print a copy</Button>
          </>
        )}
      </span>
      {msg && <span role="status" className="max-w-xs text-right text-xs text-ink-600">{msg}</span>}
    </span>
  );
}
