/**
 * Phase 2 WS-A4: backup-drill.mjs --roles-file hands the role passwords to psql on standard input, never on its
 * command line, and never prints them. psql itself is not available on the development PC, so the quoting is checked
 * against a model of psql's documented rules (single-quoted meta-command argument: '' is a quote, \\ a backslash;
 * E'' SQL literal: the same two escapes). Every password below is invented.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { credentialArgumentProblems, psqlQuoted, redactPasswords, rolePasswords, rolePasswordScript, rolesPsqlArgs, sqlLiteral } from "../../scripts/ops/role-passwords.mjs";
import { parseArgs } from "../../scripts/ops/pg-common.mjs";

/** psql: the value of a single-quoted meta-command argument. */
function unquotePsql(arg: string): string {
  expect(arg.startsWith("'") && arg.endsWith("'")).toBe(true);
  let out = "";
  const s = arg.slice(1, -1);
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "'" && s[i + 1] === "'") { out += "'"; i++; continue; }
    expect(s[i], "an unescaped quote would end the argument").not.toBe("'");
    if (s[i] === "\\") { expect(s[i + 1], "only \\\\ is produced").toBe("\\"); out += "\\"; i++; continue; }
    out += s[i];
  }
  return out;
}

/** PostgreSQL: the string an E'...' literal denotes (only the escapes sqlLiteral produces). */
function parseELiteral(lit: string): string {
  expect(lit.startsWith("E'") && lit.endsWith("'")).toBe(true);
  return unquotePsql(lit.slice(1)); // same two escape rules
}

const TRICKY = ["plain-Pa55word", "it's", "back\\slash", "\\'mix''\\\\", ":'app_password' `id` $(x) ;DROP ROLE x;--", "ünïcödé ₹ 密码", "trailing\\"];

describe("role passwords never reach a command line", () => {
  it("the psql arguments contain no password, read variables from stdin and then run the roles file", () => {
    const args = rolesPsqlArgs("scripts/ops/pg-roles.sql", "restora_drill");
    expect(args).toEqual(["-X", "-q", "-v", "ON_ERROR_STOP=1", "-f", "-", "-f", "scripts/ops/pg-roles.sql", "-d", "restora_drill"]);
    const { passwords } = rolePasswords({ DRILL_OWNER_PASSWORD: "o-S3cret", DRILL_APP_PASSWORD: "a-S3cret", DRILL_BACKUP_PASSWORD: "b-S3cret" });
    for (const pw of Object.values(passwords)) expect(args.join(" ")).not.toContain(pw);
  });

  it("backup-drill.mjs uses the stdin path and no longer builds -v name='password' arguments", () => {
    const src = fs.readFileSync(path.join(process.cwd(), "scripts", "ops", "backup-drill.mjs"), "utf8");
    expect(src).not.toMatch(/_password='/);
    expect(src).not.toMatch(/\["-v",\s*`\$\{r\}_password/);
    expect(src).toMatch(/rolesPsqlArgs\(args\["roles-file"\], source\), \{ url: src, input: rolePasswordScript\(passwords\) \}/);
    expect(src).toMatch(/redactPasswords\(e\.message, passwords\)/);
  });

  it("the stdin script sets exactly the three variables pg-roles.sql reads, each to a SQL literal of the password", () => {
    for (const pw of TRICKY) {
      const script = rolePasswordScript({ owner: pw, app: `${pw}-a`, backup: `${pw}-b` });
      const lines = script.split("\n").filter(Boolean);
      expect(lines).toHaveLength(3);
      const want: Record<string, string> = { owner: pw, app: `${pw}-a`, backup: `${pw}-b` };
      for (const line of lines) {
        const m = /^\\set (owner|app|backup)_password ('.*')$/.exec(line);
        expect(m, line).not.toBeNull();
        expect(parseELiteral(unquotePsql(m![2])), `round trip of ${JSON.stringify(pw)}`).toBe(want[m![1]]);
      }
    }
    const sql = fs.readFileSync(path.join(process.cwd(), "scripts", "ops", "pg-roles.sql"), "utf8");
    for (const r of ["owner", "app", "backup"]) expect(sql).toContain(`PASSWORD :${r}_password`);
  });

  it("refuses control characters (a line break would end the \\set command), naming the role only", () => {
    for (const bad of ["line\nbreak", "cr\rx", "tab\tx", "nul\u0000x"]) {
      expect(() => rolePasswords({ DRILL_APP_PASSWORD: bad })).toThrow(/the app role password contains a control character/);
      try { rolePasswords({ DRILL_APP_PASSWORD: bad }); } catch (e) { expect((e as Error).message).not.toContain(bad); }
    }
  });

  it("sources: a JSON file (no secret in shell history), else the environment, else the disposable local-test defaults", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "restora-rolepw-"));
    try {
      const file = path.join(dir, "pw.json");
      fs.writeFileSync(file, JSON.stringify({ owner: "f-o", app: "f-a", backup: "f-b" }));
      expect(rolePasswords({ DRILL_ROLE_PASSWORDS_FILE: file, DRILL_APP_PASSWORD: "ignored" })).toEqual({ passwords: { owner: "f-o", app: "f-a", backup: "f-b" }, source: "file" });
      fs.writeFileSync(file, JSON.stringify({ owner: "f-o", app: "" }));
      expect(() => rolePasswords({ DRILL_ROLE_PASSWORDS_FILE: file })).toThrow(/must give a non-empty "app" password/);
      fs.writeFileSync(file, "not json f-o");
      expect(() => rolePasswords({ DRILL_ROLE_PASSWORDS_FILE: file })).toThrow(/^DRILL_ROLE_PASSWORDS_FILE could not be read as JSON$/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    expect(rolePasswords({ DRILL_OWNER_PASSWORD: "e-o", DRILL_APP_PASSWORD: "e-a", DRILL_BACKUP_PASSWORD: "e-b" }).source).toBe("environment");
    expect(rolePasswords({})).toEqual({ passwords: { owner: "owner-pw-local-test", app: "app-pw-local-test", backup: "backup-pw-local-test" }, source: "local-test-default" });
    expect(rolePasswords({ DRILL_APP_PASSWORD: "e-a" }).source).toBe("mixed");
  });

  it("removes every password, including its escaped forms, from an error message", () => {
    const passwords = { owner: "it's-0wner", app: "back\\slash-app", backup: "plain-backup" };
    const stderr = `ERROR: x\nLINE 1: ALTER ROLE restora_owner PASSWORD ${sqlLiteral(passwords.owner)}; ${psqlQuoted(sqlLiteral(passwords.app))} plain-backup it''s-0wner`;
    const out = redactPasswords(stderr, passwords);
    for (const pw of Object.values(passwords)) expect(out).not.toContain(pw);
    expect(out).not.toContain("it''s-0wner");
    expect(out).not.toContain("back\\\\slash-app");
    expect(out).toContain("ERROR: x");
  });

  it("refuses password-like options and an --admin URL that carries a password", () => {
    expect(credentialArgumentProblems(parseArgs(["--source", "restora_drill", "--roles-file", "scripts/ops/pg-roles.sql"]))).toEqual([]);
    expect(credentialArgumentProblems(parseArgs(["--admin", "postgresql://postgres@localhost:5432/postgres"]))).toEqual([]);
    const withPw = credentialArgumentProblems(parseArgs(["--admin", "postgresql://postgres:Sup3rS3cret@localhost/postgres"]));
    expect(withPw.join(" ")).toMatch(/--admin must not contain a password/);
    expect(withPw.join(" ")).not.toContain("Sup3rS3cret");
    for (const flag of ["--owner-password", "--app_password", "--password", "--secret", "--pwd"]) {
      const p = credentialArgumentProblems(parseArgs([flag, "Sup3rS3cret"]));
      expect(p.join(" "), flag).toMatch(/passwords are never accepted as command-line arguments/);
      expect(p.join(" ")).not.toContain("Sup3rS3cret");
    }
    expect(credentialArgumentProblems(parseArgs(["--admin", "not a url"])).join(" ")).toMatch(/--admin must not contain a password/);
  });
});
