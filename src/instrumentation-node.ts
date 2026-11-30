/**
 * Node-runtime startup (loaded by instrumentation.ts only when NEXT_RUNTIME is
 * "nodejs").
 *
 * 1. Production env validation — throws (the server refuses to start) on
 *    missing / unsafe configuration; risky-but-allowed settings are logged as
 *    warnings on every boot. A no-op outside production.
 * 2. Password-reset delivery — registers Resend when it is configured. The
 *    reset route registers it again so a separate serverless bundle has it.
 * 3. Signal handling — SIGTERM / SIGINT drain in-flight API requests and
 *    background work before Next.js closes the server (server/ops/lifecycle.ts);
 *    unhandled rejections / uncaught exceptions are logged, never silent.
 * 4. Background work (never during `next build`, which also loads
 *    instrumentation but serves nothing):
 *      - export recovery: stale RUNNING -> FAILED, PENDING re-queued, expired purged;
 *      - the maintenance / outbox worker (server/ops/worker.ts);
 *      - graceful-shutdown tasks: worker stop, post-commit side effects,
 *        export runner, database disconnect;
 *      - desktop: the Cloud Sync loop only when that feature is served (lib/edition.ts).
 */
import { reporterFromEnv } from "@/server/observability/errorReporting";
import { productionEnvWarnings, validateProductionEnv } from "@/server/config/env";
import { log, setErrorReporter } from "@/server/observability/log";

export async function registerNode(): Promise<void> {
  try {
    validateProductionEnv();
  } catch (e) {
    log.fatal("refusing to start: invalid production configuration", { event: "config_invalid", error: (e as Error).message });
    throw e;
  }
  for (const w of productionEnvWarnings()) log.warn(`configuration: ${w}`, { event: "config_warning" });
  // Error tracking: on only with SENTRY_DSN in production (never in RESTORA Desktop).
  const reporter = reporterFromEnv();
  if (reporter) setErrorReporter(reporter);
  if (process.env.NEXT_PHASE === "phase-production-build") return;

  const { registerPasswordResetDelivery } = await import("@/server/auth/account");
  registerPasswordResetDelivery();

  const { installSignalHandlers, markReady, onShutdown } = await import("@/server/ops/lifecycle");
  installSignalHandlers();

  const { recoverExportJobs, getBackgroundExportRunner } = await import("@/server/services/exportJobs");
  const { startWorker } = await import("@/server/ops/worker");
  const { settleAfterCommit } = await import("@/server/services/afterCommit");
  const { prisma } = await import("@/server/db/client");

  startWorker(); // registers its own shutdown task first
  onShutdown("post-commit-side-effects", settleAfterCommit);
  onShutdown("export-runner", () => getBackgroundExportRunner().idle());
  onShutdown("database", async () => {
    const { disconnectCounterDb } = await import("@/server/services/counters");
    await Promise.all([prisma.$disconnect(), disconnectCounterDb()]);
  });

  if (process.env.AHAROS_DESKTOP === "1") {
    const { isFeatureEnabled } = await import("@/server/config/edition");
    if (isFeatureEnabled("cloudSync")) {
      // Installed desktop with Cloud Sync re-enabled: keep the local cache in step with the cloud (QR orders in, staff actions out).
      const { startCloudSync } = await import("@/server/sync/scheduler");
      onShutdown("cloud-sync", startCloudSync());
    } else {
      // Deferred (lib/edition.ts): no loop. Say so if an earlier link left a queue behind; nothing is touched.
      const { dormantSyncState, dormantSyncWarning } = await import("@/server/sync/dormant");
      dormantSyncState(prisma)
        .then((s) => {
          const w = dormantSyncWarning(s);
          if (w) log.warn(w, { event: "cloud_sync_dormant", ...s });
        })
        .catch((e) => log.error("cloud sync dormant check failed", { event: "cloud_sync_dormant_failed", error: e }));
    }
  }

  setImmediate(() => {
    recoverExportJobs()
      .then((r) => {
        if (r.interrupted || r.requeued || r.purged) log.info("export startup recovery", { event: "export_recovery", ...r });
      })
      .catch((e) => log.error("export startup recovery failed", { event: "export_recovery_failed", error: e }));
  });
  markReady();
  log.info("server started", { event: "startup", nodeEnv: process.env.NODE_ENV, desktop: process.env.AHAROS_DESKTOP === "1", pid: process.pid });
}
