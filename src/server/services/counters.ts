/**
 * The outlet's document counters (table InvoiceSequence): one row per outlet, period and kind. Used for kitchen ticket
 * numbers (KOT, one series per outlet) and customer order tokens (ORDER_TOKEN, one series per outlet and business day).
 * Invoices and credit notes use the same rows through invoicing.ts (gapless, per financial year).
 *
 * Concurrency:
 *  - PostgreSQL, ORDER_TOKEN: one INSERT … ON CONFLICT DO UPDATE … RETURNING in the caller's transaction. The row lock
 *    makes concurrent allocations at one outlet take turns; under READ COMMITTED (new-order placement, _workflow.ts)
 *    the second simply waits and gets the next number. Under SERIALIZABLE a concurrent increment is a serialization
 *    conflict that runInTx retries. A rolled-back transaction takes its increment with it: tokens are gap-free.
 *  - PostgreSQL, KOT (V6 increment 3): the same statement, but on its own short autocommit connection
 *    (`counterDb()`), outside the caller's transaction. Every round-send, fire and split runs SERIALIZABLE; inside it,
 *    concurrent round-sends at one outlet all updated the same counter row, so all but one were serialization
 *    failures (measured: 1 of 20 concurrent round-sends ran out of retries, 2026-11-13). Outside it the statement only
 *    waits for the row lock for the length of one UPDATE and can never cause a serialization failure. The price: a
 *    transaction that rolls back or is retried after taking a number leaves a gap in the KOT series. A KOT number is a
 *    kitchen reference, not a fiscal one, so gaps are acceptable (plan increment 3); it is never handed out twice.
 *    The connection comes from a dedicated pool of COUNTER_POOL connections, never from the main pool: the caller is
 *    holding a main-pool connection for its interactive transaction, so waiting for a second one from the same pool
 *    could deadlock a burst larger than the pool (docs/production-infrastructure.md §6.2).
 *  - SQLite (desktop): one writer at a time (runInTx queues writes), so a plain upsert in the caller's transaction is
 *    atomic and every series stays gap-free. A second connection would wait for the caller's own write lock, so KOT
 *    numbers stay in the transaction here.
 *  - A number that was committed is never reused, even when its order is cancelled; Kot (outletId, number) is unique.
 *
 * This replaces the server-wide PostgreSQL sequence "kot_number_seq" (defect ACC-D3: every outlet of every restaurant
 * on a hosted server drew from one series).
 */
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import type { Tx } from "@/server/services/_workflow";

export type CounterKind = "KOT" | "ORDER_TOKEN" | "ORDER_TOKEN_CYCLE";
/** KOT numbers are one continuous series per outlet. */
export const KOT_PERIOD = "ALL";
/** Connections of the dedicated counter pool (PostgreSQL). Each holds a row lock for one statement only. */
export const COUNTER_POOL = 2;

const onPostgres = () => /^postgres(ql)?:/.test(process.env.DATABASE_URL ?? "");

type RawClient = Pick<PrismaClient, "$queryRaw">;

let counterClient: PrismaClient | null = null;

/** The dedicated autocommit pool for KOT numbers on PostgreSQL (created on first use; never on SQLite). */
function counterDb(): PrismaClient {
  if (!counterClient) {
    const url = new URL(process.env.DATABASE_URL!);
    url.searchParams.set("connection_limit", String(COUNTER_POOL));
    if (!url.searchParams.has("pool_timeout")) url.searchParams.set("pool_timeout", "10");
    counterClient = new PrismaClient({ datasources: { db: { url: url.toString() } } });
  }
  return counterClient;
}

/** Close the counter pool (process shutdown, tests). Safe to call when it was never opened. */
export async function disconnectCounterDb(): Promise<void> {
  const c = counterClient;
  counterClient = null;
  if (c) await c.$disconnect();
}

async function upsertPg(db: RawClient, organizationId: string, outletId: string, kind: CounterKind, period: string): Promise<number> {
  const id = `cnt_${randomUUID()}`;
  const [row] = await db.$queryRaw<{ n: number }[]>`
    INSERT INTO "InvoiceSequence" ("id", "organizationId", "outletId", "fiscalYear", "kind", "lastNumber", "updatedAt")
    VALUES (${id}, ${organizationId}, ${outletId}, ${period}, ${kind}, 1, (now() AT TIME ZONE 'UTC'))
    ON CONFLICT ("outletId", "fiscalYear", "kind")
    DO UPDATE SET "lastNumber" = "InvoiceSequence"."lastNumber" + 1, "updatedAt" = (now() AT TIME ZONE 'UTC')
    RETURNING "lastNumber"::int AS n`;
  return Number(row.n);
}

export async function nextCounter(tx: Tx, organizationId: string, outletId: string, kind: CounterKind, period: string): Promise<number> {
  if (onPostgres()) return upsertPg(kind === "KOT" ? counterDb() : tx, organizationId, outletId, kind, period);
  const row = await tx.invoiceSequence.upsert({
    where: { outletId_fiscalYear_kind: { outletId, fiscalYear: period, kind } },
    create: { organizationId, outletId, fiscalYear: period, kind, lastNumber: 1 },
    update: { lastNumber: { increment: 1 } },
  });
  return row.lastNumber;
}

/**
 * Read a counter row and hold it for the rest of the caller's transaction (cyclic tokens: the cursor must not move
 * between reading it and writing the number issued). Creates the row at 0 on first use and returns its lastNumber.
 *  - PostgreSQL: an INSERT … ON CONFLICT DO UPDATE in the caller's transaction takes the row lock; a concurrent caller
 *    waits for the commit and then reads the new value (READ COMMITTED) or is retried by runInTx (SERIALIZABLE).
 *  - SQLite: writers are serialized by runInTx, so a plain upsert is enough.
 */
export async function lockCounter(tx: Tx, organizationId: string, outletId: string, kind: CounterKind, period: string): Promise<number> {
  if (onPostgres()) {
    const id = `cnt_${randomUUID()}`;
    const [row] = await tx.$queryRaw<{ n: number }[]>`
      INSERT INTO "InvoiceSequence" ("id", "organizationId", "outletId", "fiscalYear", "kind", "lastNumber", "updatedAt")
      VALUES (${id}, ${organizationId}, ${outletId}, ${period}, ${kind}, 0, (now() AT TIME ZONE 'UTC'))
      ON CONFLICT ("outletId", "fiscalYear", "kind")
      DO UPDATE SET "updatedAt" = (now() AT TIME ZONE 'UTC')
      RETURNING "lastNumber"::int AS n`;
    return Number(row.n);
  }
  const row = await tx.invoiceSequence.upsert({
    where: { outletId_fiscalYear_kind: { outletId, fiscalYear: period, kind }, organizationId },
    create: { organizationId, outletId, fiscalYear: period, kind, lastNumber: 0 },
    update: { updatedAt: new Date() },
  });
  return row.lastNumber;
}

/** Set a counter row (created if missing) to `n`: the cyclic cursor after a token is issued. */
export async function setCounter(tx: Tx, organizationId: string, outletId: string, kind: CounterKind, period: string, n: number): Promise<void> {
  await tx.invoiceSequence.upsert({
    where: { outletId_fiscalYear_kind: { outletId, fiscalYear: period, kind }, organizationId },
    create: { organizationId, outletId, fiscalYear: period, kind, lastNumber: n },
    update: { lastNumber: n },
  });
}

/** Raise a counter row to at least `n` (never lowers it): switching back to daily tokens never reissues a number. */
export async function raiseCounter(tx: Tx, organizationId: string, outletId: string, kind: CounterKind, period: string, n: number): Promise<void> {
  const row = await tx.invoiceSequence.findUnique({ where: { outletId_fiscalYear_kind: { outletId, fiscalYear: period, kind }, organizationId } });
  if (!row) await tx.invoiceSequence.create({ data: { organizationId, outletId, fiscalYear: period, kind, lastNumber: n } });
  else if (row.lastNumber < n) await tx.invoiceSequence.update({ where: { id: row.id, organizationId }, data: { lastNumber: n } });
}
