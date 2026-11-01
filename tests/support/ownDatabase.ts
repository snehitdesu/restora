/**
 * A test file of its own database — TEST SUPPORT ONLY.
 *
 * The worker tick (runWorkerTick / runScheduledJobs) works over every active outlet of every
 * tenant in its database, as it must in production. In the suite's shared per-run database that
 * is every outlet earlier files left behind, so such a file's cost grew with its position in the
 * run: about 62 ms per active outlet, nearly all of it the hourly replenishment evaluation
 * (TEST_EVIDENCE E-27, E-29), until J5 timed out at 20 s (E-23). On a full PostgreSQL run the
 * shared database holds ~480 active outlets (≈30 s for one tick), so the same isolation is
 * needed there too.
 *
 * A file that runs the unscoped tick calls this from `vi.hoisted`, before anything imports the
 * Prisma client, so the whole file (its own `prisma`, the services, the cron routes) uses a fresh
 * database built from the committed migration history, exactly as the run's own database is
 * (vitest.global-setup.ts). Nothing about the tick is mocked or scoped.
 *
 *   await vi.hoisted(async () => { (await import("../support/ownDatabase")).useOwnDatabase(); });
 *
 * SQLite: the file is prisma/test-<pid>.db for this test worker's process; the run's sweep removes
 * it if the worker dies before afterAll does.
 * PostgreSQL (TEST_DATABASE_URL): a new database `<run database>_own_<pid>_<stamp>` on the same
 * disposable server, migrated with `prisma migrate deploy` of the committed PostgreSQL history
 * (prisma/postgres/migrations), and dropped after the file. The test role needs CREATEDB (the
 * suite's database is a disposable one per run, see docs/postgres.md). Returns the database's
 * path (SQLite) or URL (PostgreSQL).
 */
import { afterAll } from "vitest";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { prepareSqliteTestDb, removeSqliteDb, sqliteTestDbPath } from "../../vitest.global-setup";

type ClientHolder = { prisma?: { $disconnect(): Promise<void> } };
const prismaCli = () => createRequire(import.meta.url).resolve("prisma/build/index.js");

function assertNoClientYet() {
  if ((globalThis as ClientHolder).prisma) {
    throw new Error("useOwnDatabase must run before the Prisma client is created (call it from vi.hoisted)");
  }
}

/** Run one SQL statement against `url` (used for CREATE / DROP DATABASE, which cannot run inside a transaction). */
function execSql(url: string, statement: string) {
  execFileSync(process.execPath, [prismaCli(), "db", "execute", "--url", url, "--stdin"], { input: statement, stdio: ["pipe", "ignore", "inherit"] });
}

function useOwnPostgresDatabase(shared: string): string {
  assertNoClientYet();
  const runUrl = new URL(shared);
  const runDb = decodeURIComponent(runUrl.pathname.replace(/^\//, ""));
  const name = `${runDb}_own_${process.pid}_${Date.now().toString(36)}`.toLowerCase().replace(/[^a-z0-9_]/g, "_").slice(0, 63);
  const ownUrl = new URL(shared);
  ownUrl.pathname = `/${name}`;
  const own = ownUrl.toString();
  execSql(shared, `CREATE DATABASE "${name}"`);
  execFileSync(process.execPath, [prismaCli(), "migrate", "deploy", "--schema", "prisma/postgres/schema.prisma"], {
    stdio: "inherit",
    env: { ...process.env, DATABASE_URL: own },
  });
  process.env.DATABASE_URL = own;
  // Registered first, so it runs after the file's own afterAll has disconnected.
  afterAll(async () => {
    await (globalThis as ClientHolder).prisma?.$disconnect();
    try {
      execSql(shared, `DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    } catch {
      // A disposable server: a leftover <run>_own_* database is removed with it.
    }
  });
  return own;
}

export function useOwnDatabase(): string | null {
  const shared = process.env.DATABASE_URL ?? "";
  if (/^postgres(ql)?:/.test(shared)) return useOwnPostgresDatabase(shared);
  if (!shared.startsWith("file:")) return null;
  assertNoClientYet();
  const own = sqliteTestDbPath(process.pid);
  const run = process.env.VITEST_SQLITE_DB;
  if (run && path.resolve(run) === path.resolve(own)) {
    throw new Error("useOwnDatabase needs its own test worker process; it would replace this run's database");
  }
  prepareSqliteTestDb(own);
  process.env.DATABASE_URL = `file:${own.replace(/\\/g, "/")}`;
  process.env.VITEST_SQLITE_DB = own;
  // Registered first, so it runs after the file's own afterAll has disconnected.
  afterAll(async () => {
    await (globalThis as ClientHolder).prisma?.$disconnect();
    try {
      removeSqliteDb(own);
    } catch {
      // Still held open (Windows): the next run's sweep removes it.
    }
  });
  return own;
}

/** The original name (SQLite-only when it was written); same function. */
export const useOwnSqliteDatabase = useOwnDatabase;
