#!/usr/bin/env node
// Applies scripts/ops/pg-roles.sql (least-privilege roles, append-only audit / ledger) WITHOUT putting a role password
// on a command line, in shell history or in this script's output (Phase 2 risk P2-R20).
//
// The manual form `psql -v owner_password="'...'" ...` shows every password in the process list and in shell history.
// This tool sends the three psql variables on psql's STANDARD INPUT instead (scripts/ops/role-passwords.mjs, the same
// path backup-drill.mjs uses), then runs the roles file in that session.
//
//   ROLES_ADMIN_URL=postgresql://<admin>@db-host/restora \
//   ROLE_PASSWORDS_FILE=/secure/role-passwords.json \
//     node scripts/ops/apply-roles.mjs [--roles-file scripts/ops/pg-roles.sql]
//
// Inputs (environment only; a password is never accepted as an argument):
//   ROLES_ADMIN_URL       the superuser / cloud admin connection, set from a secret store (not typed inline). Its
//                         password may be in the URL or in ~/.pgpass. It reaches psql as libpq environment variables,
//                         never as an argument, and is never printed.
//   ROLE_PASSWORDS_FILE   JSON {"owner": "...", "app": "...", "backup": "..."}; readable by the operator only. OR
//   ROLE_OWNER_PASSWORD / ROLE_APP_PASSWORD / ROLE_BACKUP_PASSWORD, injected by a secret store (never typed inline).
// Unlike the drill there are NO default passwords: a missing password stops the tool before psql starts.
//
// Server log (risk P2-R18): PostgreSQL logs a failing statement, and ALTER ROLE ... PASSWORD carries the password. The
// session therefore first asks the server not to log statements (needs superuser or the SET privilege; where the admin
// role lacks it the tool says so and continues, and the server's logs must then be treated as sensitive if a step fails).
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs, redactUrl, run } from "./pg-common.mjs";
import { credentialArgumentProblems, redactPasswords, rolePasswords, rolePasswordScript, rolesPsqlArgs } from "./role-passwords.mjs";

/** Sent before the passwords: stop this session's statements reaching the server log, where the role allows it. */
export const STATEMENT_LOG_GUARD = [
  "DO $guard$ BEGIN",
  "  PERFORM set_config('log_min_error_statement', 'panic', false);",
  "  PERFORM set_config('log_statement', 'none', false);",
  "  PERFORM set_config('log_min_duration_statement', '-1', false);",
  "EXCEPTION WHEN insufficient_privilege THEN",
  "  RAISE NOTICE 'statement logging could not be disabled for this session: treat the server log as sensitive if a step fails';",
  "END $guard$;",
  "",
].join("\n");

/**
 * The role passwords for a real (non-drill) database: from the file or the three variables, never a default.
 * @param {Record<string, string | undefined>} [env]
 */
export function productionRolePasswords(env = process.env) {
  const { passwords, source } = rolePasswords({
    DRILL_ROLE_PASSWORDS_FILE: env.ROLE_PASSWORDS_FILE,
    DRILL_OWNER_PASSWORD: env.ROLE_OWNER_PASSWORD,
    DRILL_APP_PASSWORD: env.ROLE_APP_PASSWORD,
    DRILL_BACKUP_PASSWORD: env.ROLE_BACKUP_PASSWORD,
  });
  if (source !== "file" && source !== "environment") {
    throw new Error("set ROLE_PASSWORDS_FILE, or all of ROLE_OWNER_PASSWORD, ROLE_APP_PASSWORD and ROLE_BACKUP_PASSWORD: there are no default role passwords outside the drill");
  }
  if (new Set(Object.values(passwords)).size !== 3) throw new Error("the owner, app and backup roles must have three different passwords");
  return { passwords, source };
}

/**
 * @param {string[]} argv
 * @param {Record<string, string | undefined>} [env]
 */
export async function main(argv, env = process.env) {
  const args = parseArgs(argv);
  const problems = credentialArgumentProblems(args);
  if (problems.length) throw new Error(`refusing: ${problems.join("; ")}`);
  const admin = env.ROLES_ADMIN_URL;
  if (!admin) throw new Error("usage: ROLES_ADMIN_URL=postgresql://<admin>@host/<database> ROLE_PASSWORDS_FILE=<json> node scripts/ops/apply-roles.mjs [--roles-file <file>]");
  const rolesFile = typeof args["roles-file"] === "string" ? args["roles-file"] : path.join("scripts", "ops", "pg-roles.sql");
  const { passwords, source } = productionRolePasswords(env);
  const database = decodeURIComponent(new URL(admin).pathname.replace(/^\//, ""));
  if (!database) throw new Error("ROLES_ADMIN_URL must name the database (…/restora)");
  console.log(`apply-roles: ${rolesFile} on database "${database}"; role passwords from: ${source}`);
  await run("psql", rolesPsqlArgs(rolesFile, database), { url: admin, input: STATEMENT_LOG_GUARD + rolePasswordScript(passwords) }).catch((e) => {
    throw new Error(redactPasswords(e.message, passwords));
  });
  console.log("apply-roles: roles, privileges and append-only rules applied");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(`apply-roles: ${redactUrl(e.message)}`);
    process.exit(1);
  });
}
