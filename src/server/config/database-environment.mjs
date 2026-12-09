/**
 * Which environment (production / staging) a server and its database belong to, and the start-up refusal when they
 * do not match. Plain JavaScript so that BOTH start-up steps use the same rules:
 *  - scripts/hosted-migrate.mjs, which runs `prisma migrate deploy` BEFORE the server starts (it must refuse before
 *    any migration touches a database that belongs to another environment);
 *  - src/server/config/env.ts validateProductionEnv, at server start.
 *
 * Classification is explicit and fails closed. Nothing is guessed from a host name or a provider:
 *  - not NODE_ENV=production                → not checked (development and test runs; NODE_ENV is set explicitly by the
 *                                             hosted images and the E2E harness);
 *  - AHAROS_DESKTOP=1                       → the desktop app (one loopback process, its own database): not checked;
 *  - a platform that states its environment → that environment (Vercel: VERCEL=1 + VERCEL_ENV production / preview;
 *                                             Railway: RAILWAY_ENVIRONMENT_NAME, only "production" is production);
 *  - any other production server on PostgreSQL (Antideploy, self-hosted, a CI E2E server)
 *                                           → RESTORA_DEPLOYMENT_ENVIRONMENT must declare "production" or "staging".
 *                                             Missing or any other value: the server refuses to start. An unknown
 *                                             server is never treated as development.
 *
 * On every checked server:
 *  - RESTORA_DATABASE_ENVIRONMENT ("production" | "staging"), set next to the DATABASE_URL record, must equal the
 *    server's environment;
 *  - RESTORA_DEPLOYMENT_ENVIRONMENT, when set on a platform that states its own environment, must agree with it;
 *  - PRODUCTION_DATABASE_HOST (the production database's host name: a label, not a secret) makes a staging server
 *    whose DATABASE_URL or DIRECT_DATABASE_URL points at that host refuse to start, and a production server whose
 *    DATABASE_URL points elsewhere refuse to start. On a server with no platform variable it is REQUIRED: the two
 *    declarations above are labels typed by an operator, and this is the only check against the URL itself.
 *    Neon's pooled host `ep-x-pooler.<rest>` and direct host `ep-x.<rest>` are the same database.
 *
 * Messages name variables and expected labels only. A variable's value (which may be a URL with a password if it was
 * pasted into the wrong variable) is never included.
 */

export const ENVIRONMENT_TIERS = ["production", "staging"];

const NEON_POOLER = /^(ep-[a-z0-9-]+?)-pooler(\..+)$/i;
const POSTGRES_URL = /^postgres(ql)?:\/\//i;

/** @param {string | undefined} v */
const isSet = (v) => v !== undefined && v.trim() !== "";

/** @param {string | undefined} v */
const tierOf = (v) => (isSet(v) ? v.trim().toLowerCase() : undefined);

/**
 * Host name of a URL, lower case, with a Neon pooled host reduced to its direct endpoint. null when not a URL.
 * @param {string | undefined} url
 * @returns {string | null}
 */
export function databaseHostOf(url) {
  try {
    if (!isSet(url)) return null;
    const host = new URL(url.trim()).hostname.toLowerCase();
    return canonicalHost(host);
  } catch {
    return null;
  }
}

/** @param {string} host */
const canonicalHost = (host) => {
  const m = NEON_POOLER.exec(host);
  return m ? `${m[1]}${m[2]}`.toLowerCase() : host;
};

/** @param {Record<string, string | undefined>} env */
export const isPostgresUrl = (env) => POSTGRES_URL.test(env.DATABASE_URL?.trim() ?? "");

/**
 * The hosted platform environment this server runs in, when the platform says so. null for the desktop app, local
 * runs and hosts that set no platform variable (Antideploy, self-hosted).
 * @param {Record<string, string | undefined>} [env]
 * @returns {{ tier: "production" | "staging"; label: string; stagingLabel: string } | null}
 */
export function hostedDeployment(env = process.env) {
  const vercelEnv = env.VERCEL_ENV;
  if (env.VERCEL === "1" && (vercelEnv === "production" || vercelEnv === "preview")) {
    return { tier: vercelEnv === "production" ? "production" : "staging", label: `Vercel ${vercelEnv}`, stagingLabel: "Preview (staging)" };
  }
  const railwayEnv = env.RAILWAY_ENVIRONMENT_NAME?.trim();
  if (railwayEnv) {
    const tier = railwayEnv.toLowerCase() === "production" ? "production" : "staging";
    return { tier, label: `Railway ${tier}`, stagingLabel: "Railway non-production (staging)" };
  }
  return null;
}

/**
 * The environment this server must prove it belongs to, or why it cannot be classified.
 *  - { checked: false }                       development / test / desktop / a non-PostgreSQL server with no platform;
 *  - { checked: true, tier, label, ... }      classified (platform or explicit declaration);
 *  - { checked: true, tier: null, problems }  a server that must be classified and is not: refuse to start.
 * @param {Record<string, string | undefined>} [env]
 * @returns {{ checked: false } | { checked: true; tier: "production" | "staging" | null; label: string; stagingLabel: string; declaredOnly: boolean; problems: string[] }}
 */
export function classifyServerEnvironment(env = process.env) {
  if (env.NODE_ENV !== "production" || env.AHAROS_DESKTOP === "1") return { checked: false };
  const platform = hostedDeployment(env);
  const declared = tierOf(env.RESTORA_DEPLOYMENT_ENVIRONMENT);
  const problems = [];
  if (declared !== undefined && !ENVIRONMENT_TIERS.includes(declared)) {
    problems.push(`RESTORA_DEPLOYMENT_ENVIRONMENT must be "production" or "staging"`);
  }
  if (platform) {
    if (declared !== undefined && ENVIRONMENT_TIERS.includes(declared) && declared !== platform.tier) {
      problems.push(`RESTORA_DEPLOYMENT_ENVIRONMENT does not match this ${platform.label} deployment (expected "${platform.tier}")`);
    }
    return { checked: true, tier: platform.tier, label: platform.label, stagingLabel: platform.stagingLabel, declaredOnly: false, problems };
  }
  if (!isPostgresUrl(env)) return problems.length ? { checked: true, tier: null, label: "production server", stagingLabel: "staging", declaredOnly: true, problems } : { checked: false };
  if (declared === undefined) {
    problems.push(`RESTORA_DEPLOYMENT_ENVIRONMENT is required on a PostgreSQL production server with no hosting-platform variable (Antideploy, self-hosted): declare "production" or "staging"`);
  }
  const tier = declared === "production" || declared === "staging" ? declared : null;
  return { checked: true, tier, label: tier ? `declared ${tier} server` : "PostgreSQL production server", stagingLabel: "declared staging server", declaredOnly: true, problems };
}

/**
 * Every reason this server must not start (and must not migrate) against its database. Empty when it may.
 * @param {Record<string, string | undefined>} [env]
 * @returns {string[]}
 */
export function databaseEnvironmentProblems(env = process.env) {
  const c = classifyServerEnvironment(env);
  if (!c.checked) return [];
  const problems = [...c.problems];
  if (c.tier === null) return problems; // unclassified: nothing below can be judged, and the server is refused anyway

  const expected = c.tier;
  const declaredDb = tierOf(env.RESTORA_DATABASE_ENVIRONMENT);
  const where = c.declaredOnly ? "on a PostgreSQL production server" : "on a hosted deployment";
  if (!declaredDb) problems.push(`RESTORA_DATABASE_ENVIRONMENT is required ${where} (expected "${expected}" for ${c.label})`);
  else if (declaredDb !== expected) problems.push(`RESTORA_DATABASE_ENVIRONMENT does not match this ${c.label} deployment (expected "${expected}"): the database records are assigned to the wrong environment`);

  const prodHostRaw = env.PRODUCTION_DATABASE_HOST?.trim().toLowerCase();
  const prodHost = prodHostRaw ? canonicalHost(prodHostRaw) : null;
  if (c.declaredOnly && !prodHost) {
    problems.push(`PRODUCTION_DATABASE_HOST is required on a PostgreSQL production server with no hosting-platform variable (the production database's host name; staging refuses to use it, production must use it)`);
  }
  const dbHost = databaseHostOf(env.DATABASE_URL);
  const directHost = databaseHostOf(env.DIRECT_DATABASE_URL);
  if (expected === "staging" && prodHost) {
    if (dbHost && dbHost === prodHost) problems.push(`DATABASE_URL points at PRODUCTION_DATABASE_HOST on a ${c.stagingLabel} deployment: staging must use its own database or branch`);
    if (directHost && directHost === prodHost) problems.push(`DIRECT_DATABASE_URL points at PRODUCTION_DATABASE_HOST on a ${c.stagingLabel} deployment: staging must never migrate the production database`);
  }
  if (expected === "production" && prodHost) {
    if (dbHost && dbHost !== prodHost) problems.push("DATABASE_URL does not point at PRODUCTION_DATABASE_HOST on the Production deployment");
    if (directHost && directHost !== prodHost) problems.push("DIRECT_DATABASE_URL does not point at PRODUCTION_DATABASE_HOST on the Production deployment");
  }
  return problems;
}
