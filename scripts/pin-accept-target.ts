/**
 * Guard for the disposable PIN-acceptance seed. A target is allowed only when
 * it is a SQLite file inside this worktree and is not an evidence or dev database.
 */
import path from "node:path";

const REFUSED_NAMES = new Set(["pin-accept.db", "dev.db", "build-scratch.db"]);

export function assertDisposableSqliteTarget(databaseUrl: string | undefined, cwd = process.cwd()): string {
  if (!databaseUrl?.startsWith("file:")) {
    throw new Error("DATABASE_URL must be a file: SQLite URL for a disposable database inside this worktree");
  }
  let spec = databaseUrl.slice("file:".length);
  if (spec.startsWith("//")) spec = spec.replace(/^\/\/\/?/, "");
  if (/^[A-Za-z]\|/.test(spec)) spec = spec.replace("|", ":");
  const resolved = path.resolve(cwd, spec);
  const root = path.resolve(cwd);
  const lower = resolved.toLowerCase();
  const rootLower = root.toLowerCase();
  if (lower !== rootLower && !lower.startsWith(rootLower + path.sep)) {
    throw new Error("Refusing a database outside this worktree");
  }
  if (lower.includes(`${path.sep}program files${path.sep}`) || lower.includes(`${path.sep}restoratestvm${path.sep}`) || lower.includes(`${path.sep}appdata${path.sep}aharos${path.sep}`)) {
    throw new Error("Refusing a protected application database path");
  }
  const base = path.basename(resolved).toLowerCase();
  if (REFUSED_NAMES.has(base)) throw new Error(`Refusing ${base}: it is an evidence or development database`);
  return resolved;
}
