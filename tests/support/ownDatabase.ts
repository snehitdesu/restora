/**
 * A test file of its own database — TEST SUPPORT ONLY.
 *
 * The worker tick (runWorkerTick / runScheduledJobs) works over every active outlet of every
 * tenant in its database, as it must in production. In the suite's shared per-run SQLite file
 * that is every outlet earlier files left behind, so such a file's cost grew with its position in
 * the run: about 62 ms per active outlet, nearly all of it the hourly replenishment evaluation
 * (TEST_EVIDENCE E-27, E-29), until J5 timed out at 20 s (E-23).
 *
 * A file that runs the unscoped tick calls this from `vi.hoisted`, before anything imports the
 * Prisma client, so the whole file (its own `prisma`, the services, the cron routes) uses a fresh
 * database built from the committed SQLite migration history, exactly as the run's own database is
 * (vitest.global-setup.ts). Nothing about the tick is mocked or scoped.
 *
 *   await vi.hoisted(async () => { (await import("../support/ownDatabase")).useOwnSqliteDatabase(); });
 *
 * The file is prisma/test-<pid>.db for this test worker's process: the run's sweep removes it if
 * the worker dies before afterAll does. Against PostgreSQL (TEST_DATABASE_URL) this does nothing:
 * that database is a disposable one per run and the file shares it as before.
 */
import { afterAll } from "vitest";
import path from "node:path";
import { prepareSqliteTestDb, removeSqliteDb, sqliteTestDbPath } from "../../vitest.global-setup";

type ClientHolder = { prisma?: { $disconnect(): Promise<void> } };

export function useOwnSqliteDatabase(): string | null {
  const shared = process.env.DATABASE_URL ?? "";
  if (!shared.startsWith("file:")) return null;
  if ((globalThis as ClientHolder).prisma) {
    throw new Error("useOwnSqliteDatabase must run before the Prisma client is created (call it from vi.hoisted)");
  }
  const own = sqliteTestDbPath(process.pid);
  const run = process.env.VITEST_SQLITE_DB;
  if (run && path.resolve(run) === path.resolve(own)) {
    throw new Error("useOwnSqliteDatabase needs its own test worker process; it would replace this run's database");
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
