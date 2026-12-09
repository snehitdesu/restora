/**
 * Maintenance / outbox worker (in-process, started by instrumentation).
 *
 * Business transactions never wait for side effects: messages, aggregator
 * status pushes, prints and exports are durable rows written after the commit
 * (services/afterCommit.ts). This worker makes those rows converge after
 * failures and restarts. Every tick (OUTBOX_WORKER_INTERVAL_MS, default 30 s):
 *
 *  1. Due retries — IntegrationDelivery FAILED with nextAttemptAt <= now and
 *     attempts < maxAttempts (MESSAGE, AGGREGATOR_STATUS, ACCOUNTING_SYNC) are re-sent. The
 *     services set nextAttemptAt only for retryable failures, on the bounded
 *     exponential schedule 1 min / 5 min / 30 min / 2 h (integrations/http.ts);
 *     after maxAttempts the row stays FAILED (given up) for manual retry, and an
 *     alert is raised. A row is claimed by a compare-and-set on
 *     (status, attempts, nextAttemptAt) so two ticks / instances never send it
 *     twice; the delivery's idempotency key prevents duplicates at creation.
 *  2. Stuck work (crash between "row written" and "outcome recorded", older
 *     than OUTBOX_STUCK_SECONDS, default 300):
 *       - PENDING AGGREGATOR_STATUS / AGGREGATOR_ITEM -> FAILED + due now (a status or on/off push is safe to repeat);
 *       - PENDING MESSAGE -> FAILED, NOT auto-retried (it may have reached the
 *         provider: re-sending could text the guest twice) — manual retry;
 *       - PENDING ACCOUNTING_SYNC -> FAILED; Zoho Books is retried (the journal is looked up
 *         by reference first), Tally is NOT (no lookup: check the books first);
 *       - QUEUED PrintJob -> FAILED, NOT auto-printed (a late KOT / receipt
 *         would confuse the floor) — reprint from the print queue;
 *       - RUNNING ExportJob older than EXPORT_STALE_MINUTES -> FAILED.
 *     Inbound webhooks stuck in RECEIVED are reclaimed by the provider's own
 *     retry (pos.checkIdempotency); here they are only counted and alerted.
 *  3. Hourly housekeeping — expired sessions and password links older than 7
 *     days are deleted; backup freshness (BACKUP_STATUS_FILE) is checked.
 *  4. Pending online payments, LAST (it waits on banks): gateway payments still
 *     PENDING a few minutes after checkout are re-asked at the bank
 *     (services/paymentRecovery.ts) within a call and time budget, so a slow
 *     bank never delays the work above or overruns a cron function. A capture
 *     the guest's browser never reported is settled (and its QR order released
 *     to the kitchen, or held if late) through payment.verifyPayment; anything
 *     undecided, or a bank that does not answer, leaves the payment PENDING.
 *
 * A failing tick (e.g. database down) is logged + alerted and the next tick
 * tries again; the worker never crashes the process. Graceful shutdown stops
 * the timer and waits for the running tick.
 */
import { promises as fs } from "node:fs";
import type { PrismaClient } from "@prisma/client";
import { prisma } from "@/server/db/client";
import { systemContext } from "@/server/auth/context";
import { purgeExpiredSessions } from "@/server/auth/session";
import { purgeOwnerSignups } from "@/server/auth/ownerSignup";
import { purgeTwoFactorChallenges } from "@/server/auth/twoFactor";
import { purgeSharedCarts } from "@/server/services/sharedCart";
import { deliverMessage } from "@/server/services/messaging";
import { pushAggregatorStatus } from "@/server/services/aggregatorSync";
import { deliverItemAvailability } from "@/server/services/aggregatorMenu";
import { sweepRateLimitWindows } from "@/server/api/rateLimitDb";
import { deliverAccountingSync, recoverInterruptedAccountingSync } from "@/server/services/accountingSync";
import { failStaleExportJobs } from "@/server/services/exportJobs";
import { webhookClaimStaleMs } from "@/server/services/pos";
import { nextAttemptAt, safeMessage } from "@/integrations/http";
import { log } from "@/server/observability/log";
import { inc } from "@/server/observability/metrics";
import { raiseAlert } from "@/server/observability/alerts";
import { onShutdown } from "@/server/ops/lifecycle";
import { runScheduledJobs } from "@/server/ops/scheduled";
import { recheckPendingPayments, type RecheckResult } from "@/server/services/paymentRecovery";
import { isFeatureEnabled } from "@/server/config/edition";
import { failInterruptedWindowsJobs, retryDuePrintJobs, WINDOWS_AUTO_PRINT_WINDOW_MS, WINDOWS_NOT_TAKEN } from "@/server/services/printing";
import { OVERDUE_GRACE_MS } from "@/server/ops/backupHealth";

const envInt = (name: string, d: number, min = 1) => {
  const n = Number(process.env[name]);
  return Number.isInteger(n) && n >= min ? n : d;
};
export const workerIntervalMs = () => envInt("OUTBOX_WORKER_INTERVAL_MS", 30_000, 1000);
export const stuckMs = () => envInt("OUTBOX_STUCK_SECONDS", 300, 30) * 1000;
const HOUSEKEEPING_MS = 60 * 60_000;
const BATCH = 50;

export const INTERRUPTED_MESSAGE = "Interrupted before the outcome was recorded (server restart?); check the provider before retrying";
export const INTERRUPTED_PRINT = "Not printed: RESTORA restarted before it could print. Print again from the print queue if it is still needed";

export type TickResult = { retried: number; sent: number; givenUp: number; stuckDeliveries: number; stuckPrints: number; staleExports: number; stuckWebhooks: number; printRetries?: number; housekeeping?: { sessions: number; passwordTokens: number }; paymentRecheck?: RecheckResult };

/** 1. Re-send due deliveries. */
export async function retryDueDeliveries(db: PrismaClient = prisma, now = new Date()) {
  const due = await db.integrationDelivery.findMany({
    // Ordering-platform deliveries only where that feature is served (RESTORA Desktop defers it, lib/edition.ts): their rows are left as they are.
    where: { status: "FAILED", kind: { in: isFeatureEnabled("aggregators") ? ["MESSAGE", "AGGREGATOR_STATUS", "AGGREGATOR_ITEM", "ACCOUNTING_SYNC"] : ["MESSAGE", "ACCOUNTING_SYNC"] }, nextAttemptAt: { lte: now } },
    orderBy: { nextAttemptAt: "asc" },
    take: BATCH,
  });
  let retried = 0, sent = 0, givenUp = 0;
  for (const d of due) {
    if (d.attempts >= d.maxAttempts) {
      await db.integrationDelivery.updateMany({ where: { id: d.id, status: "FAILED", attempts: d.attempts }, data: { nextAttemptAt: null } });
      continue;
    }
    // Claim: only the caller that clears nextAttemptAt on the unchanged row sends.
    const claim = await db.integrationDelivery.updateMany({ where: { id: d.id, status: "FAILED", attempts: d.attempts, nextAttemptAt: d.nextAttemptAt }, data: { nextAttemptAt: null } });
    if (claim.count !== 1) continue;
    retried++;
    const ctx = systemContext(d.organizationId, d.outletId ? [d.outletId] : []);
    try {
      let after: { status: string; attempts: number; maxAttempts: number; nextAttemptAt: Date | null } | null = null;
      if (d.kind === "MESSAGE") after = await deliverMessage(ctx, d.id, db);
      else if (d.kind === "ACCOUNTING_SYNC") after = await deliverAccountingSync(d.id, db);
      else if (d.kind === "AGGREGATOR_ITEM") after = await deliverItemAvailability(ctx, d.id, db);
      else if (d.sourceId) after = await pushAggregatorStatus(ctx, d.sourceId, (JSON.parse(d.payload) as { status: "READY" }).status, db);
      if (after && (after.status === "SENT" || after.status === "DELIVERED")) sent++;
      else if (after && after.status === "FAILED" && !after.nextAttemptAt) {
        givenUp++;
        inc("restora_job_failures_total", { type: "delivery_given_up" });
        raiseAlert("integration_given_up", "warning", "An outbound integration delivery failed permanently and needs a manual retry", { deliveryId: d.id, kind: d.kind, provider: d.provider, attempts: after.attempts });
      }
    } catch (e) {
      inc("restora_job_failures_total", { type: "delivery_retry" });
      log.error("delivery retry failed", { event: "delivery_retry_failed", deliveryId: d.id, kind: d.kind, error: e });
      // Count the attempt (so a permanently broken adapter cannot loop forever) and reschedule while attempts remain.
      const attempts = d.attempts + 1;
      await db.integrationDelivery.updateMany({
        where: { id: d.id, status: "FAILED", attempts: d.attempts, nextAttemptAt: null },
        data: { attempts, lastError: safeMessage(e), nextAttemptAt: attempts < d.maxAttempts ? nextAttemptAt(attempts, now) : null },
      });
    }
  }
  return { retried, sent, givenUp };
}

/** 2. Rows abandoned between "written" and "outcome recorded". */
export async function recoverStuckWork(db: PrismaClient = prisma, now = new Date()) {
  const cutoff = new Date(now.getTime() - stuckMs());
  const aggregator = await db.integrationDelivery.updateMany({
    where: { status: "PENDING", kind: { in: ["AGGREGATOR_STATUS", "AGGREGATOR_ITEM"] }, updatedAt: { lt: cutoff } },
    data: { status: "FAILED", lastError: INTERRUPTED_MESSAGE, nextAttemptAt: now },
  });
  const messages = await db.integrationDelivery.updateMany({
    where: { status: "PENDING", kind: "MESSAGE", updatedAt: { lt: cutoff } },
    data: { status: "FAILED", lastError: INTERRUPTED_MESSAGE, nextAttemptAt: null },
  });
  // Accounting sync: Zoho is safe to retry (the reference is looked up first); Tally waits for a person.
  const accounting = await recoverInterruptedAccountingSync(db, cutoff, now);
  const network = await db.printJob.updateMany({ where: { status: "QUEUED", createdAt: { lt: cutoff }, printer: { transport: { not: "WINDOWS" } } }, data: { status: "FAILED", lastError: INTERRUPTED_PRINT } });
  // Windows printers (RESTORA Desktop): no automatic print once the window has passed; a job the desktop app took and
  // never reported may have printed, so it is failed without an automatic retry (services/printing.ts).
  const windowEnd = new Date(now.getTime() - WINDOWS_AUTO_PRINT_WINDOW_MS);
  const notTaken = await db.printJob.updateMany({ where: { status: "QUEUED", nextAttemptAt: { lt: windowEnd }, printer: { transport: "WINDOWS" } }, data: { status: "FAILED", lastError: WINDOWS_NOT_TAKEN, nextAttemptAt: null } });
  await db.printJob.updateMany({ where: { status: "FAILED", nextAttemptAt: { lt: windowEnd }, printer: { transport: "WINDOWS" } }, data: { nextAttemptAt: null } });
  const interrupted = await failInterruptedWindowsJobs(db, cutoff);
  const prints = { count: network.count + notTaken.count + interrupted };
  const staleExports = await failStaleExportJobs(db, now);
  const stuckWebhooks = await db.webhookEvent.count({ where: { status: "RECEIVED", receivedAt: { lt: new Date(now.getTime() - webhookClaimStaleMs()) } } });
  const stuckDeliveries = aggregator.count + messages.count + accounting;
  if (stuckDeliveries || prints.count || staleExports) {
    inc("restora_job_failures_total", { type: "interrupted" }, stuckDeliveries + prints.count + staleExports);
    log.warn("recovered interrupted background work", { event: "stuck_recovered", deliveries: stuckDeliveries, prints: prints.count, exports: staleExports });
  }
  if (stuckWebhooks) raiseAlert("webhook_stuck", "warning", "Inbound webhooks were claimed but never finished; they are re-processed when the provider retries", { count: stuckWebhooks });
  return { stuckDeliveries, stuckPrints: prints.count, staleExports, stuckWebhooks };
}

/** 3a. Delete expired sessions, long-expired password links and sign-up requests, ended rate-limit windows and long-ended shared carts. */
export async function housekeeping(db: PrismaClient = prisma, now = new Date()) {
  const sessions = await purgeExpiredSessions(db);
  const tokens = await db.passwordToken.deleteMany({ where: { expiresAt: { lt: new Date(now.getTime() - 7 * 24 * 3600_000) } } });
  const signups = await purgeOwnerSignups(db, now).catch((e) => {
    log.warn("sign-up requests were not purged", { event: "housekeeping_signup_skipped", error: e instanceof Error ? e.name : "Error" });
    return 0;
  });
  await purgeTwoFactorChallenges(db, now).catch(() => 0);
  // Like the rate-limit table below: a database without the shared-cart table yet must not stop the rest of housekeeping.
  const sharedCarts = await purgeSharedCarts(db, now).catch(() => 0);
  // The table only matters with RATE_LIMIT_STORE=database; a database that has not
  // applied its migration yet must not stop the rest of housekeeping.
  const rateLimitWindows = await sweepRateLimitWindows(db, now.getTime()).catch((e) => {
    log.warn("rate-limit windows were not swept", { event: "housekeeping_rate_limit_skipped", error: e instanceof Error ? e.name : "Error" });
    return 0;
  });
  if (sessions || tokens.count || signups || rateLimitWindows || sharedCarts) log.info("housekeeping", { event: "housekeeping", sessions, passwordTokens: tokens.count, ownerSignups: signups, rateLimitWindows, sharedCarts });
  return { sessions, passwordTokens: tokens.count };
}

/** nextDueAt: written by RESTORA Desktop's backup scheduler (desktop/main/backupSchedule.ts). */
export type BackupStatus = { lastSuccessAt?: string; lastFailureAt?: string; lastError?: string; lastFile?: string; nextDueAt?: string };

/** 3b. Read the status file the backup script maintains (BACKUP_STATUS_FILE). */
export async function readBackupStatus(file = process.env.BACKUP_STATUS_FILE): Promise<BackupStatus | null> {
  if (!file) return null;
  try {
    return JSON.parse(await fs.readFile(file, "utf8")) as BackupStatus;
  } catch {
    return {};
  }
}

export async function checkBackupFreshness(now = new Date()): Promise<"ok" | "stale" | "failed" | "unconfigured"> {
  const st = await readBackupStatus();
  if (!st) return "unconfigured";
  const maxAgeMs = envInt("BACKUP_MAX_AGE_HOURS", 26) * 3600_000;
  const ok = st.lastSuccessAt ? Date.parse(st.lastSuccessAt) : NaN;
  const bad = st.lastFailureAt ? Date.parse(st.lastFailureAt) : NaN;
  if (Number.isFinite(bad) && (!Number.isFinite(ok) || bad > ok)) {
    raiseAlert("backup_failed", "critical", "The most recent database backup FAILED", { lastFailureAt: st.lastFailureAt, error: st.lastError });
    return "failed";
  }
  // A scheduler that says the next backup is not overdue yet (the desktop app was closed overnight and has just
  // started, so its first backup is a minute away) is trusted over the age rule.
  const due = st.nextDueAt ? Date.parse(st.nextDueAt) : NaN;
  if (Number.isFinite(due) && now.getTime() <= due + OVERDUE_GRACE_MS) return "ok";
  if (!Number.isFinite(ok) || now.getTime() - ok > maxAgeMs) {
    raiseAlert("backup_stale", "critical", "No successful database backup within BACKUP_MAX_AGE_HOURS", { lastSuccessAt: st.lastSuccessAt ?? null });
    return "stale";
  }
  return "ok";
}

let lastHousekeeping = 0;
/** One worker pass (exported for tests and for the ops script). */
/** Default time a tick may spend asking banks about pending payments (the in-process tick runs every 30 s and never overlaps). */
export const PAYMENT_RECHECK_BUDGET_MS = 20_000;

export async function runWorkerTick(db: PrismaClient = prisma, now = new Date(), opts: { housekeeping?: boolean; paymentRecheck?: { deadlineAt?: number; maxCalls?: number } | false } = {}): Promise<TickResult> {
  const r = await retryDueDeliveries(db, now);
  const s = await recoverStuckWork(db, now);
  const result: TickResult = { ...r, ...s };
  // Once-a-day jobs (nightly POS re-pull, ...) claim their own JobRun; a failing job never stops the tick.
  try { result.printRetries = (await retryDuePrintJobs(db, now)).retried; } catch (e) { inc("restora_job_failures_total", { type: "print_retry" }); log.error("print retries failed", { event: "print_retry_failed", error: e }); }
  try { await runScheduledJobs(db, now); } catch (e) { inc("restora_job_failures_total", { type: "scheduled" }); log.error("scheduled jobs failed", { event: "scheduled_failed", error: e }); }
  const doHk = opts.housekeeping ?? now.getTime() - lastHousekeeping >= HOUSEKEEPING_MS;
  if (doHk) {
    lastHousekeeping = now.getTime();
    result.housekeeping = await housekeeping(db, now);
    await checkBackupFreshness(now);
  }
  // Asking banks about pending gateway payments: only where online gateways are served (deferred in RESTORA Desktop).
  if (opts.paymentRecheck !== false && isFeatureEnabled("onlinePayments")) {
    try {
      result.paymentRecheck = await recheckPendingPayments(db, now, { deadlineAt: opts.paymentRecheck?.deadlineAt ?? Date.now() + PAYMENT_RECHECK_BUDGET_MS, maxCalls: opts.paymentRecheck?.maxCalls });
    } catch (e) {
      inc("restora_job_failures_total", { type: "payment_recheck" });
      log.error("pending payment recheck failed", { event: "payment_recheck_failed", error: e });
    }
  }
  return result;
}

// ---------------- process-wide scheduler ----------------

type WorkerState = { timer: NodeJS.Timeout | null; running: Promise<unknown> | null; stopped: boolean; lastTickAt: number | null; lastError: string | null };
const g = globalThis as unknown as { __restoraWorker?: WorkerState };
const ws: WorkerState = (g.__restoraWorker ??= { timer: null, running: null, stopped: false, lastTickAt: null, lastError: null });

export function workerState() {
  return { running: Boolean(ws.timer) && !ws.stopped, lastTickAt: ws.lastTickAt, lastError: ws.lastError };
}

/** Keys startWorker reads. Index signature keeps `process.env` assignable. */
export type WorkerProcessEnv = {
  WORKER_DISABLED?: string;
  VERCEL?: string;
  [key: string]: string | undefined;
};

/** True when this process should run the setInterval worker. Vercel uses cron instead. */
export function inProcessWorkerEnabled(env: WorkerProcessEnv = process.env): boolean {
  return env.WORKER_DISABLED !== "true" && env.VERCEL !== "1";
}

/** Start the periodic worker once per process (no-op when WORKER_DISABLED=true or on Vercel). */
export function startWorker(): void {
  if (ws.timer || !inProcessWorkerEnabled()) return;
  ws.stopped = false;
  const tick = () => {
    if (ws.running || ws.stopped) return;
    ws.running = runWorkerTick()
      .then((r) => {
        ws.lastTickAt = Date.now();
        ws.lastError = null;
        if (r.retried || r.stuckDeliveries || r.stuckPrints || r.staleExports) log.info("worker tick", { event: "worker_tick", ...r });
      })
      .catch((e) => {
        ws.lastError = e instanceof Error ? e.name : "error";
        inc("restora_job_failures_total", { type: "worker_tick" });
        log.error("maintenance worker tick failed", { event: "worker_failed", error: e });
        raiseAlert("worker_failed", "critical", "The background maintenance worker could not run (database unavailable?)", {});
      })
      .finally(() => {
        ws.running = null;
      });
  };
  ws.timer = setInterval(tick, workerIntervalMs());
  ws.timer.unref();
  setTimeout(tick, 5_000).unref(); // first pass soon after boot: recovers work interrupted by the previous process
  onShutdown("maintenance-worker", stopWorker);
  log.info("maintenance worker started", { event: "worker_started", intervalMs: workerIntervalMs() });
}

export async function stopWorker(): Promise<void> {
  ws.stopped = true;
  if (ws.timer) clearInterval(ws.timer);
  ws.timer = null;
  if (ws.running) await ws.running;
}
