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
 *   nothing and does not start.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { databaseEnvironmentProblems } from "../src/server/config/database-environment.mjs";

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
 * The same server / database environment rules the app enforces at start (src/server/config/database-environment.mjs),
 * checked here FIRST: a server that is unclassified, or whose database belongs to another environment, must refuse
 * before `migrate deploy` touches that database. Returns the problems (variable names only, never values).
 * @param {Record<string, string | undefined>} [env]
 * @returns {string[]}
 */
export function environmentGuardProblems(env = process.env) {
  return databaseEnvironmentProblems(env);
}

/** @param {Record<string, string | undefined>} [env] */
export async function main(env = process.env) {
  const refused = environmentGuardProblems(env);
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
