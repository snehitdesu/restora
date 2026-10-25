/**
 * Server side of the edition switch (lib/edition.ts): which edition this process is, and the 404 gate
 * for deferred features.
 *
 * - Edition: "desktop" exactly when AHAROS_DESKTOP=1 (set by the Electron main process), else "hosted".
 * - AHAROS_DESKTOP_FEATURES (desktop only): a comma list of deferred features to serve anyway, e.g.
 *   "cloudSync". It can only ENABLE; unknown names are ignored. Used by the suites that keep the archived
 *   code tested. The installed app cannot set it: the Electron main process starts the server with an
 *   allow-listed environment (desktop/main/policy.ts childEnv), so a shipped desktop stays desktop-only.
 * - Read on every call (not cached), so tests can switch editions with vi.stubEnv.
 *
 * A disabled feature answers exactly like a route that does not exist ("Unknown endpoint", 404),
 * before authentication, so its absence reveals nothing and no check is skipped.
 */
import { enabledFeatures, featureEnabled, parseFeatureList, type Edition, type Feature } from "@/lib/edition";
import { NotFoundError } from "@/server/db/scope";

export function currentEdition(env: NodeJS.ProcessEnv = process.env): Edition {
  return env.AHAROS_DESKTOP === "1" ? "desktop" : "hosted";
}

function reenabled(env: NodeJS.ProcessEnv): Set<Feature> {
  return parseFeatureList(env.AHAROS_DESKTOP_FEATURES);
}

export function isFeatureEnabled(feature: Feature, env: NodeJS.ProcessEnv = process.env): boolean {
  return featureEnabled(feature, currentEdition(env), reenabled(env));
}

/** The features this process serves (handed to the client shell). */
export function servedFeatures(env: NodeJS.ProcessEnv = process.env): Feature[] {
  return enabledFeatures(currentEdition(env), reenabled(env));
}

/** API gate: a deferred feature is an unknown endpoint. */
export function assertFeature(feature: Feature): void {
  if (!isFeatureEnabled(feature)) throw new NotFoundError("Unknown endpoint");
}
