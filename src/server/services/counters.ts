/**
 * The outlet's document counters (table InvoiceSequence): one row per outlet, period and kind, incremented in the
 * caller's transaction. Used for kitchen ticket numbers (KOT, one series per outlet) and customer order tokens
 * (ORDER_TOKEN, one series per outlet and business day). Invoices and credit notes use the same rows through
 * invoicing.ts (gapless, per financial year).
 *
 * Concurrency:
 *  - PostgreSQL: one INSERT … ON CONFLICT DO UPDATE … RETURNING. The row lock makes concurrent allocations at one outlet
 *    take turns; under READ COMMITTED (new-order placement, _workflow.ts) the second simply waits and gets the next
 *    number. Under SERIALIZABLE a concurrent increment is a serialization conflict that runInTx retries. Numbers are
 *    never handed out twice: the unique row is the only source, and Kot / Order carry unique indexes on top.
 *  - SQLite: one writer at a time (runInTx queues writes), so a plain upsert is atomic.
 *  - A transaction that rolls back takes its increment with it, so numbers stay gap-free on both databases; a number
 *    that was committed is never reused, even when its order is cancelled.
 *
 * This replaces the server-wide PostgreSQL sequence "kot_number_seq" (defect ACC-D3: every outlet of every restaurant
 * on a hosted server drew from one series).
 */
import { randomUUID } from "node:crypto";
import type { Tx } from "@/server/services/_workflow";

export type CounterKind = "KOT" | "ORDER_TOKEN";
/** KOT numbers are one continuous series per outlet. */
export const KOT_PERIOD = "ALL";

const onPostgres = () => /^postgres(ql)?:/.test(process.env.DATABASE_URL ?? "");

export async function nextCounter(tx: Tx, organizationId: string, outletId: string, kind: CounterKind, period: string): Promise<number> {
  if (onPostgres()) {
    const id = `cnt_${randomUUID()}`;
    const [row] = await tx.$queryRaw<{ n: number }[]>`
      INSERT INTO "InvoiceSequence" ("id", "organizationId", "outletId", "fiscalYear", "kind", "lastNumber", "updatedAt")
      VALUES (${id}, ${organizationId}, ${outletId}, ${period}, ${kind}, 1, (now() AT TIME ZONE 'UTC'))
      ON CONFLICT ("outletId", "fiscalYear", "kind")
      DO UPDATE SET "lastNumber" = "InvoiceSequence"."lastNumber" + 1, "updatedAt" = (now() AT TIME ZONE 'UTC')
      RETURNING "lastNumber"::int AS n`;
    return Number(row.n);
  }
  const row = await tx.invoiceSequence.upsert({
    where: { outletId_fiscalYear_kind: { outletId, fiscalYear: period, kind } },
    create: { organizationId, outletId, fiscalYear: period, kind, lastNumber: 1 },
    update: { lastNumber: { increment: 1 } },
  });
  return row.lastNumber;
}
