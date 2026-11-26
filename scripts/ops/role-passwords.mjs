// Role passwords for scripts/ops/pg-roles.sql, handed to psql WITHOUT putting them on a command line.
//
// pg-roles.sql reads three psql variables (:owner_password, :app_password, :backup_password), each expected to hold a
// quoted SQL literal. Passing them as `psql -v name='...'` puts every password in the process list (`ps`, Task Manager,
// /proc/<pid>/cmdline) and, when typed, in shell history. Here they are written as `\set` commands to psql's STANDARD
// INPUT, which no other process can read, and the roles file follows as a second script in the same session:
//
//   psql -X -q -v ON_ERROR_STOP=1 -f - -f <roles file> -d <db>     (stdin: three \set lines)
//
// Sources, in order (a password is never accepted as a command-line argument):
//   1. DRILL_ROLE_PASSWORDS_FILE: path to a JSON file {"owner": "...", "app": "...", "backup": "..."} (all three);
//      the path is not a secret, so this is the way to avoid passwords in shell history;
//   2. DRILL_OWNER_PASSWORD / DRILL_APP_PASSWORD / DRILL_BACKUP_PASSWORD (set them from a secret store or CI secret,
//      never typed inline on a command line, which would put them in shell history);
//   3. "<role>-pw-local-test": the drill runs on DISPOSABLE databases only (backup-drill.mjs refuses other names).
// Messages name the variable or role, never a password.
import fs from "node:fs";

export const ROLES = /** @type {const} */ (["owner", "app", "backup"]);

/** A password psql's `\set` line could not carry intact (a line break ends the command) or SQL would truncate (NUL). */
const hasControlCharacter = (s) => [...s].some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f);

/**
 * @param {Record<string, string | undefined>} [env]
 * @returns {{ passwords: Record<"owner" | "app" | "backup", string>; source: "file" | "environment" | "local-test-default" | "mixed" }}
 */
export function rolePasswords(env = process.env) {
  /** @type {Record<string, string>} */
  const out = {};
  const sources = new Set();
  const file = env.DRILL_ROLE_PASSWORDS_FILE?.trim();
  if (file) {
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      throw new Error("DRILL_ROLE_PASSWORDS_FILE could not be read as JSON");
    }
    for (const r of ROLES) {
      const v = parsed?.[r];
      if (typeof v !== "string" || v === "") throw new Error(`DRILL_ROLE_PASSWORDS_FILE must give a non-empty "${r}" password`);
      out[r] = v;
    }
    sources.add("file");
  } else {
    for (const r of ROLES) {
      const v = env[`DRILL_${r.toUpperCase()}_PASSWORD`];
      if (v !== undefined && v !== "") {
        out[r] = v;
        sources.add("environment");
      } else {
        out[r] = `${r}-pw-local-test`;
        sources.add("local-test-default");
      }
    }
  }
  for (const r of ROLES) {
    if (hasControlCharacter(out[r])) throw new Error(`the ${r} role password contains a control character (line break, tab or NUL), which cannot be passed safely`);
  }
  const source = sources.size === 1 ? [...sources][0] : "mixed";
  return { passwords: /** @type {Record<"owner" | "app" | "backup", string>} */ (out), source };
}

/** A SQL string literal that is correct whatever standard_conforming_strings is: E'…' with \ and ' escaped. */
export const sqlLiteral = (s) => `E'${s.replace(/\\/g, "\\\\").replace(/'/g, "''")}'`;

/** A single-quoted psql meta-command argument: inside it, \\ is a backslash and '' is a quote; nothing is interpolated. */
export const psqlQuoted = (s) => `'${s.replace(/\\/g, "\\\\").replace(/'/g, "''")}'`;

/**
 * The psql script sent on standard input before the roles file: `\set <role>_password <quoted SQL literal>`.
 * @param {Record<"owner" | "app" | "backup", string>} passwords
 */
export function rolePasswordScript(passwords) {
  return ROLES.map((r) => `\\set ${r}_password ${psqlQuoted(sqlLiteral(passwords[r]))}\n`).join("");
}

/**
 * psql arguments: the variables come from stdin (`-f -`), then the roles file runs in the same session. No password
 * is in this list.
 * @param {string} rolesFile
 * @param {string} database
 */
export const rolesPsqlArgs = (rolesFile, database) => ["-X", "-q", "-v", "ON_ERROR_STOP=1", "-f", "-", "-f", rolesFile, "-d", database];

/**
 * Removes every password (and its escaped forms) from a message, e.g. psql's stderr echoing a failing statement.
 * @param {string} message
 * @param {Record<string, string>} passwords
 */
export function redactPasswords(message, passwords) {
  let m = String(message);
  for (const pw of Object.values(passwords)) {
    for (const form of new Set([pw, sqlLiteral(pw), psqlQuoted(sqlLiteral(pw)), pw.replace(/'/g, "''"), pw.replace(/\\/g, "\\\\")])) {
      if (form) m = m.split(form).join("***");
    }
  }
  return m;
}

/**
 * Refuses command-line arguments that would carry a credential: any option named like a password, and an --admin URL
 * that contains a password (use DRILL_ADMIN_URL in the environment instead).
 * @param {Record<string, unknown>} args parsed by pg-common parseArgs
 */
export function credentialArgumentProblems(args) {
  const problems = [];
  for (const k of Object.keys(args)) {
    if (k !== "_" && /pass(word)?|secret|pwd/i.test(k)) problems.push(`--${k}: passwords are never accepted as command-line arguments (see scripts/ops/role-passwords.mjs)`);
  }
  if (typeof args.admin === "string") {
    let hasPassword = true;
    try {
      hasPassword = new URL(args.admin).password !== "";
    } catch {
      hasPassword = true; // unparseable: refuse rather than guess
    }
    if (hasPassword) problems.push("--admin must not contain a password (it would be visible in the process list and shell history); set DRILL_ADMIN_URL in the environment instead");
  }
  return problems;
}
