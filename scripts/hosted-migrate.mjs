/**
 * Hosted (Antideploy) start-up step: apply the committed PostgreSQL migrations, then let the server start.
 * The Dockerfile runs `node scripts/hosted-migrate.mjs && exec next start ...`, so a failed migration stops the start.
 *
 * - Committed history only: `prisma migrate deploy --schema prisma/postgres/schema.prisma`. In the image that history is
 *   prisma/migrations, the upload builder's SHA-256-verified copy of prisma/postgres/migrations, selected by the hosted
 *   prisma.config.ts (scripts/hosted-prisma-config.ts). Prisma finding no migration at all is a failure, never "up to
 *   date". Never `db push`, never `migrate dev` / `reset`, never a seed.
 * - Prisma Migrate holds a session-level advisory lock for the whole run, which a transaction-mode pooler (Neon's
 *   "-pooler" endpoint, the DATABASE_URL the platform gives the app) cannot keep, so the migration runs on the DIRECT
 *   endpoint. The running app keeps the pooled DATABASE_URL.
 *     - DIRECT_DATABASE_URL, when set, is used as given (it must be a PostgreSQL URL).
 *     - Otherwise a Neon pooled host `ep-<name>-pooler.<rest>` becomes `ep-<name>.<rest>`, Neon's documented direct
 *       endpoint for the same compute. Any other host that names a pooler is refused (set DIRECT_DATABASE_URL);
 *       a host that is not a pooler is used unchanged.
 * - Fails closed with a message that names the problem only: a connection string is never printed. Prisma's own
 *   output is passed through with any URL masked.
 * - Retries only when the database could not be reached (a suspended Neon compute wakes on the first connection).
 * - Before anything else, the server / database environment guard (src/server/config/database-environment.mjs) must
 *   pass: an unclassified production server, or one whose database is declared for another environment, migrates
 *   nothing and does not start. On a production server the migration gate (migrationGateProblems) must pass too:
 *   an approved schema target that equals this release's newest migration, and a backup recorded for that target.
 * - The hosted prisma.config.ts runs the SAME two checks inside Antideploy's own `prisma migrate deploy` step, which
 *   runs before this file (INF-02): a missing or wrong setting fails that step, and a failed migration step never goes
 *   live (the previous version keeps serving).
 */
import { spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { classifyServerEnvironment, databaseEnvironmentProblems } from "../src/server/config/database-environment.mjs";

export const PG_SCHEMA = "prisma/postgres/schema.prisma";
const NEON_POOLER = /^(ep-[a-z0-9-]+?)-pooler(\..+)$/i;
const UNREACHABLE = /\bP1001\b|\bP1002\b|\bP1017\b|Can't reach database server|Timed out|timed out|ECONNRESET|ETIMEDOUT|ECONNREFUSED|EAI_AGAIN/;
const RETRY_DELAYS_MS = [5_000, 15_000];

export class HostedMigrateError extends Error {}

function parsePostgresUrl(name, value) {
  let u;
  try {
    u = new URL(value);
  } catch {
    throw new HostedMigrateError(`${name} is not a valid URL`);
  }
  if (u.protocol !== "postgres:" && u.protocol !== "postgresql:") throw new HostedMigrateError(`${name} is not a PostgreSQL URL`);
  if (!u.hostname) throw new HostedMigrateError(`${name} has no host`);
  return u;
}

/**
 * The URL `prisma migrate deploy` should use, from the environment. Throws HostedMigrateError (never echoing a value)
 * when it cannot be determined safely. Adds connect_timeout=30 when none is set, so a waking compute is not given up on.
 * @param {Record<string, string | undefined>} [env]
 * @returns {string}
 */
export function directDatabaseUrl(env = process.env) {
  const explicit = env.DIRECT_DATABASE_URL?.trim();
  const pooled = env.DATABASE_URL?.trim();
  if (!explicit && !pooled) throw new HostedMigrateError("DATABASE_URL is not set");
  const u = explicit ? parsePostgresUrl("DIRECT_DATABASE_URL", explicit) : parsePostgresUrl("DATABASE_URL", pooled);
  if (!explicit) {
    const m = NEON_POOLER.exec(u.hostname);
    if (m) u.hostname = `${m[1]}${m[2]}`;
    else if (/pooler|pgbouncer/i.test(u.hostname)) {
      throw new HostedMigrateError("DATABASE_URL points at a connection pooler whose direct endpoint is not known; set DIRECT_DATABASE_URL");
    }
  }
  if (/pooler/i.test(u.hostname)) throw new HostedMigrateError("the migration URL still points at a pooler; set DIRECT_DATABASE_URL to the direct endpoint");
  if (!u.searchParams.has("connect_timeout")) u.searchParams.set("connect_timeout", "30");
  return u.toString();
}

/** Masks every URL in Prisma's output (it prints the host and database name, never the password; this is belt and braces). */
export const maskUrls = (s) => s.replace(/\b(postgres(?:ql)?|https?):\/\/[^\s"'<>]+/gi, (_, p) => `${p}://<redacted>`);

/** Prisma's output for an empty or missing migration history: it exits 0 having applied nothing. */
export const noMigrationsFound = (output) => /\bNo migrations? found\b/i.test(output);

function runMigrateOnce(url) {
  const cli = createRequire(import.meta.url).resolve("prisma/build/index.js");
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [cli, "migrate", "deploy", "--schema", PG_SCHEMA], {
      env: { ...process.env, DATABASE_URL: url, PRISMA_HIDE_UPDATE_MESSAGE: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    const pass = (stream) => (chunk) => {
      const text = maskUrls(chunk.toString("utf8"));
      output += text;
      stream.write(text);
    };
    child.stdout.on("data", pass(process.stdout));
    child.stderr.on("data", pass(process.stderr));
    child.on("error", (e) => resolve({ code: 1, output: `${output}\n${e.message}` }));
    child.on("close", (code) => resolve({ code: code ?? 1, output }));
  });
}

/**
 * The environment the guard judges. This file and the hosted prisma.config.ts run only inside a hosted image, so the
 * server is ALWAYS treated as a production-mode server: a missing or different NODE_ENV (a platform migrate step that
 * does not inherit the image's ENV, an operator's one-off shell) never turns the guard off, and neither does a stray
 * AHAROS_DESKTOP. The caller's environment object is not changed.
 * @param {Record<string, string | undefined>} env
 */
const hostedView = (env) => ({ ...env, NODE_ENV: "production", AHAROS_DESKTOP: undefined });

/**
 * The same server / database environment rules the app enforces at start (src/server/config/database-environment.mjs),
 * checked here FIRST: a server that is unclassified, or whose database belongs to another environment, must refuse
 * before `migrate deploy` touches that database. Returns the problems (variable names only, never values).
 * Used by main() below AND by the hosted prisma.config.ts (scripts/hosted-prisma-config.ts), which is what Antideploy's
 * own migration step loads before the container starts (INF-02).
 * @param {Record<string, string | undefined>} [env]
 * @returns {string[]}
 */
export function environmentGuardProblems(env = process.env) {
  return databaseEnvironmentProblems(hostedView(env));
}

/** Release-specific approval of the production schema target (INF-02 / V6 release Phase C). */
export const MIGRATION_TARGET_VAR = "RESTORA_MIGRATION_TARGET";
/** "<migration target>:<backup reference>": the verified pre-migration backup, bound to the target it protects. */
export const MIGRATION_BACKUP_VAR = "RESTORA_PRE_MIGRATION_BACKUP";

/**
 * The migration folders a history ships, oldest first (Prisma applies them in name order). Only folders that contain
 * a migration.sql count, exactly as Prisma counts them.
 * @param {string} historyDir
 * @returns {string[]}
 */
export function shippedMigrations(historyDir) {
  return readdirSync(historyDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(path.join(historyDir, d.name, "migration.sql")))
    .map((d) => d.name)
    .sort();
}

/**
 * Production-only migration gate, checked after the environment guard and before any database connection:
 *  - RESTORA_MIGRATION_TARGET must name the newest migration this release ships. An operator approves a schema
 *    target explicitly; a release that ships a different history (an unexpected build, a stale variable) migrates
 *    nothing.
 *  - RESTORA_PRE_MIGRATION_BACKUP must be "<that same target>:<backup reference>": the operator records the verified
 *    backup taken for this target. A backup recorded for an older target is refused, so every new schema target needs
 *    a new backup record. This is an attestation (no code here can inspect the provider's backup); the release
 *    runbook requires the backup to be verified before the variable is set.
 * Staging and unclassified servers are not gated here (the environment guard already refuses unclassified ones).
 * Messages name variables and the shipped migration name only, never the backup reference.
 * @param {Record<string, string | undefined>} env
 * @param {string} historyDir
 * @returns {string[]}
 */
export function migrationGateProblems(env, historyDir) {
  const c = classifyServerEnvironment(hostedView(env));
  if (!c.checked || c.tier !== "production") return [];
  let names;
  try {
    names = shippedMigrations(historyDir);
  } catch {
    return [`the migration history ${historyDir} cannot be read`];
  }
  if (names.length === 0) return [`the migration history ${historyDir} has no migration`];
  const latest = names[names.length - 1];
  const problems = [];
  const target = env[MIGRATION_TARGET_VAR]?.trim();
  if (!target) problems.push(`${MIGRATION_TARGET_VAR} is required on the production deployment: set it to "${latest}", the newest migration this release ships, to approve that schema target`);
  else if (target !== latest) problems.push(`${MIGRATION_TARGET_VAR} does not match the newest migration this release ships ("${latest}"): the approved schema target and the release differ`);
  const backup = env[MIGRATION_BACKUP_VAR]?.trim() ?? "";
  const sep = backup.indexOf(":");
  if (!backup) problems.push(`${MIGRATION_BACKUP_VAR} is required on the production deployment: "${latest}:<reference of the verified backup taken before this migration>"`);
  else if (sep <= 0 || sep === backup.length - 1) problems.push(`${MIGRATION_BACKUP_VAR} must be "<migration target>:<backup reference>"`);
  else if (backup.slice(0, sep) !== latest) problems.push(`${MIGRATION_BACKUP_VAR} records a backup for another schema target: take and verify a backup for "${latest}" first`);
  return problems;
}

/** The history `prisma migrate deploy` uses in this image: the Antideploy upload's (prisma.config.ts) or the committed one. */
export const historyDirFor = (root = process.cwd()) =>
  existsSync(path.join(root, "prisma.config.ts")) ? path.join(root, "prisma", "migrations") : path.join(root, "prisma", "postgres", "migrations");

/**
 * @param {Record<string, string | undefined>} [env]
 * @param {string} [root] the image's working directory (tests pass a scratch copy)
 */
export async function main(env = process.env, root = process.cwd()) {
  const refused = [...environmentGuardProblems(env)];
  if (refused.length === 0) refused.push(...migrationGateProblems(env, historyDirFor(root)));
  if (refused.length) {
    console.error(`hosted-migrate: refusing to migrate; the server / database environment is not safe:\n- ${refused.join("\n- ")}`);
    return 1;
  }
  if (!existsSync(PG_SCHEMA)) throw new HostedMigrateError(`${PG_SCHEMA} is missing: build with PRISMA_CLIENT=postgresql (npm run build) first`);
  const url = directDatabaseUrl(env);
  for (let attempt = 0; ; attempt++) {
    console.log(`hosted-migrate: applying committed PostgreSQL migrations (attempt ${attempt + 1})`);
    const { code, output } = await runMigrateOnce(url);
    if (code === 0 && noMigrationsFound(output)) {
      console.error("hosted-migrate: Prisma found no migration to apply (the history is empty or missing); the server is not started");
      return 1;
    }
    if (code === 0) {
      console.log("hosted-migrate: migrations are up to date");
      return 0;
    }
    if (attempt < RETRY_DELAYS_MS.length && UNREACHABLE.test(output)) {
      console.error(`hosted-migrate: database not reachable, retrying in ${RETRY_DELAYS_MS[attempt] / 1000} s`);
      await new Promise((r) => setTimeout(r, RETRY_DELAYS_MS[attempt]));
      continue;
    }
    console.error(`hosted-migrate: prisma migrate deploy failed (exit ${code}); the server is not started`);
    return code || 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().then(
    (code) => process.exit(code),
    (e) => {
      console.error(`hosted-migrate: ${e instanceof HostedMigrateError ? e.message : "unexpected error"}`);
      if (!(e instanceof HostedMigrateError)) console.error(maskUrls(String(e?.stack ?? e)));
      process.exit(1);
    },
  );
}
