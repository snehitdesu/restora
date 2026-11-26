/**
 * Print agent (main process): prints the jobs the local server queued for printers installed in Windows (a USB
 * thermal printer on its Windows driver) — automatic kitchen tickets, receipts, test pages.
 *
 * Loop: on start it tells the server that jobs a previous run had taken are orphaned ("recover": they may or may not
 * have printed, so they are not retried automatically). Then, every interval, it claims the due jobs and prints each
 * silently to the named Windows printer, one at a time, and reports the outcome:
 *  - Windows accepted the job → `ok` (the server records SPOOLED: paper is not confirmed);
 *  - the printer is not in Windows' list, or Chromium refused the job → `retryable` (nothing reached Windows);
 *  - Windows never answered → not retryable (it may still print).
 * A report the server did not receive is kept and sent again, so a job is not left "printing" by a server restart.
 *
 * The page is the server's self-contained HTML; it is printed in a sandboxed window with JavaScript disabled
 * (hardware.ts). Nothing here is reachable from the app window.
 */
import type { Logger } from "./log";

export type AgentJob = { id: string; kind: string; printerName: string; html: string };
export type AgentPrintOutcome = { ok: true; simulated: boolean } | { ok: false; error: string; retryable: boolean };
export type AgentReport = { jobId: string } & AgentPrintOutcome;

export type PrintAgentDeps = {
  /** POST { action, ... } to the server's print-agent endpoint; resolves with its `data`, rejects when unreachable. */
  call: (body: Record<string, unknown>) => Promise<unknown>;
  /** The printer names Windows reports now. */
  listPrinters: () => Promise<string[]>;
  print: (job: AgentJob) => Promise<AgentPrintOutcome>;
  log: Pick<Logger, "info" | "warn" | "error">;
};

export const PRINT_AGENT_INTERVAL_MS = 1_500;

export class PrintAgent {
  private timer: NodeJS.Timeout | null = null;
  private busy: Promise<void> | null = null;
  private recovered: boolean;
  private unsent: AgentReport[] = [];
  private lastProblem = "";
  private lastContactAt: Date | null = null;
  private lastPrintAt: Date | null = null;
  private printed = 0;

  /**
   * recoverOnStart: true for the local desktop (its own server). A print station of a cloud restaurant passes false:
   * "recover" would touch the whole outlet's jobs; the hosted server's maintenance sweep fails jobs claimed and never
   * reported instead (ops/worker.ts, failInterruptedWindowsJobs with a cutoff).
   */
  constructor(private readonly deps: PrintAgentDeps, opts: { recoverOnStart?: boolean } = {}) {
    this.recovered = opts.recoverOnStart === false;
  }

  /** For the "Printing Status" dialog: last successful contact with the server, last print, last problem. */
  status(): { lastContactAt: Date | null; lastPrintAt: Date | null; printed: number; problem: string | null } {
    return { lastContactAt: this.lastContactAt, lastPrintAt: this.lastPrintAt, printed: this.printed, problem: this.lastProblem || null };
  }

  start(intervalMs = PRINT_AGENT_INTERVAL_MS): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), intervalMs);
    void this.tick();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.busy;
  }

  /** One pass (exported for tests). Overlapping calls share the running pass. */
  tick(): Promise<void> {
    this.busy ??= this.pass().finally(() => (this.busy = null));
    return this.busy;
  }

  private async pass(): Promise<void> {
    try {
      if (!this.recovered) {
        const r = (await this.deps.call({ action: "recover" })) as { interrupted?: number } | null;
        this.recovered = true;
        if (r?.interrupted) this.deps.log.warn(`Print agent: ${r.interrupted} print job(s) were interrupted by the previous run (outcome unknown; not retried automatically)`);
      }
      await this.flush();
      if (this.unsent.length) return; // the server is not taking reports: do not take more work
      const claimed = (await this.deps.call({ action: "claim" })) as { jobs?: AgentJob[] } | null;
      this.lastContactAt = new Date();
      this.lastProblem = "";
      const jobs = claimed?.jobs ?? [];
      if (!jobs.length) return;
      let names: string[] | null = null;
      for (const job of jobs) {
        let outcome: AgentPrintOutcome;
        try {
          names ??= await this.deps.listPrinters();
          outcome = names.includes(job.printerName)
            ? await this.deps.print(job)
            : { ok: false, error: `Windows does not list the printer "${job.printerName}" (unplugged, switched off, or its driver removed?)`, retryable: true };
        } catch (e) {
          outcome = { ok: false, error: `Could not print: ${(e as Error)?.message ?? "unknown error"}`, retryable: true };
        }
        this.deps.log.info(`Print agent: ${job.kind} job ${job.id} → ${outcome.ok ? (outcome.simulated ? "simulated" : "spooled to Windows") : `failed (${outcome.retryable ? "will retry" : "not retried"}): ${outcome.error}`}`);
        this.unsent.push({ jobId: job.id, ...outcome });
        if (outcome.ok) {
          this.printed += 1;
          this.lastPrintAt = new Date();
        }
        // Every claimed job is printed even if a report cannot be delivered now (it is kept and sent next pass).
        await this.flush().catch(() => undefined);
      }
      await this.flush();
      this.lastProblem = "";
    } catch (e) {
      // The server is restarting or busy: try again next pass. Log a repeated problem once.
      const msg = (e as Error)?.message ?? String(e);
      if (msg !== this.lastProblem) this.deps.log.warn(`Print agent: ${msg}`);
      this.lastProblem = msg;
    }
  }

  private async flush(): Promise<void> {
    while (this.unsent.length) {
      const { jobId, ...result } = this.unsent[0];
      await this.deps.call({ action: "result", result: { jobId, ...result } });
      this.unsent.shift();
    }
  }
}

/** POST helper for the agent endpoint: Bearer token, JSON, `data` out; any non-2xx is an error. */
export function agentCaller(origin: () => string | null, token: string, fetchImpl: typeof fetch = fetch) {
  return async (body: Record<string, unknown>): Promise<unknown> => {
    const base = origin();
    if (!base) throw new Error("RESTORA server is not running");
    const res = await fetchImpl(`${base}/api/desktop/print-agent`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    const json = (await res.json().catch(() => null)) as { ok?: boolean; data?: unknown; error?: { message?: string } } | null;
    if (!res.ok || !json?.ok) throw new Error(`print queue answered ${res.status}${json?.error?.message ? `: ${json.error.message}` : ""}`);
    return json.data;
  };
}
