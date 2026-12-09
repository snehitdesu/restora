/**
 * Live-payment authorization (B2, docs/per-restaurant-payments.md).
 *
 * Real money moves only on a deployment that is EXPLICITLY approved for it, judged by the SAME server / database
 * environment rules the server already enforces at start and before migrating (./database-environment.mjs).
 * NODE_ENV=production alone is not enough. Every condition must hold, otherwise live payments are refused (fail
 * closed):
 *
 *   - a production build (NODE_ENV=production), not the desktop app;
 *   - the server is classified (classifyServerEnvironment) as production with no problems: by its hosting platform
 *     (Vercel / Railway), or, with no platform variable (Antideploy, self-hosted), by RESTORA_DEPLOYMENT_ENVIRONMENT;
 *   - databaseEnvironmentProblems() is empty: RESTORA_DATABASE_ENVIRONMENT=production and, on a server with no
 *     platform variable, DATABASE_URL pointing at PRODUCTION_DATABASE_HOST. A copy of production's settings on
 *     another app points at that app's own database and is refused here;
 *   - RESTORA_LIVE_PAYMENTS=enabled (default: disabled).
 *
 * Test-mode (SANDBOX) payments run only where no real guest pays: development / test builds, and servers classified
 * staging with no environment problems. Never on production, and never where the classification is ambiguous.
 *
 * Reasons name conditions and variables only, never a variable's value.
 */
import { classifyServerEnvironment, databaseEnvironmentProblems } from "./database-environment.mjs";

export type LivePaymentsStatus = { allowed: boolean; reason: string };

const refused = (reason: string): LivePaymentsStatus => ({ allowed: false, reason });

/** Whether this deployment may take LIVE (real-money) payments, and why not. */
export function livePaymentsStatus(env: NodeJS.ProcessEnv = process.env): LivePaymentsStatus {
  if (env.NODE_ENV !== "production") return refused("not a production build");
  if (env.AHAROS_DESKTOP === "1") return refused("the desktop app takes counter payments only");
  const server = classifyServerEnvironment(env);
  if (!server.checked) return refused("the server's environment is not classified (no hosting platform and no PostgreSQL production database)");
  if (server.tier === null || server.problems.length) return refused("the server's environment is ambiguous (see the start-up environment check)");
  if (server.tier !== "production") return refused(`the server is classified as ${server.label}`);
  if (databaseEnvironmentProblems(env).length) return refused("the database environment check failed (RESTORA_DATABASE_ENVIRONMENT / PRODUCTION_DATABASE_HOST)");
  if (env.RESTORA_LIVE_PAYMENTS?.trim() !== "enabled") return refused("live payments are not enabled (RESTORA_LIVE_PAYMENTS)");
  return { allowed: true, reason: "approved production deployment" };
}

/** Whether this deployment may take test-mode (SANDBOX) payments: never on production, never when ambiguous. */
export function sandboxPaymentsAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.NODE_ENV !== "production") return true;
  if (env.AHAROS_DESKTOP === "1") return false;
  const server = classifyServerEnvironment(env);
  return server.checked && server.tier === "staging" && server.problems.length === 0 && databaseEnvironmentProblems(env).length === 0;
}

/** Connection modes guest checkout may use on this deployment (may be empty: no online payment at all). */
export function allowedPaymentModes(env: NodeJS.ProcessEnv = process.env): Array<"LIVE" | "SANDBOX"> {
  const modes: Array<"LIVE" | "SANDBOX"> = [];
  if (livePaymentsStatus(env).allowed) modes.push("LIVE");
  if (sandboxPaymentsAllowed(env)) modes.push("SANDBOX");
  return modes;
}
