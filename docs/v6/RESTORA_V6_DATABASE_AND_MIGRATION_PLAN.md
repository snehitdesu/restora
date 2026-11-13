# RESTORA V6 database and migration plan

## 1. Current state

- **Schema.** `prisma/schema.prisma` has 137 models. The PostgreSQL schema is generated from it
  (`scripts/pg-schema.mjs` to `prisma/postgres/schema.prisma`, gitignored).
- **Migrations.**
  - SQLite: 44, in `prisma/migrations`.
  - PostgreSQL: 34, in `prisma/postgres/migrations`. This includes the uncommitted `20261113120000_order_tokens` in both
    trees.
  - Hosted production has 33 applied.
- **Expected-migration guard.** `server/ops/readiness.ts` `EXPECTED_MIGRATION` must name the newest migration, and it
  must exist in **both** trees (`tests/ops/infrastructure.test.ts`).
- **Hosted migrations.** Applied only by `prisma migrate deploy`. `db push` is refused by policy (20 tests).
- **Append-only tables.** 4 triggers on PostgreSQL; ledger and audit tables cannot be updated or deleted.
- **Tenancy columns.** `organizationId` is on business rows. There are **no RLS policies**.

## 2. Rules for every V6 migration

1. Additive first: new nullable or defaulted columns, new tables, new indexes. Destructive steps (drops, type changes)
   only in a later release, after the code no longer reads the old shape.
2. Written for both trees, with the same name, and `EXPECTED_MIGRATION` updated.
3. Data backfills are idempotent and deterministic (no `now()`-dependent results other than timestamps).
4. Each migration records its rollback story in its header:
   - "previous release still runs" (additive), or
   - an explicit down script, tested on a disposable database.
5. Checks:
   - Fresh database: `migrate deploy`, then `migrate status` clean, then `migrate diff` "No difference" (PostgreSQL).
   - The SQLite test databases build.
   - An **upgrade from a copy of a populated database at the previous migration** succeeds. The copy is synthetic
     data, never production.
6. Never against production without Owner authorization (release runbook).

## 3. Planned V6 schema changes (in stage order)

| Stage | Migration | Content | Rollback |
|---|---|---|---|
| 4 | `20261113120000_order_tokens` (exists, uncommitted) | `Outlet.tokenPrefix`, `Outlet.businessDayStartsAt`; `Order.tokenNo/tokenDate/token` + index; KOT counter rows seeded per outlet from `MAX(Kot.number)` | Additive; `kot_number_seq` kept so rc.6 still runs. **Change before commit:** the `businessDayStartsAt` default to `'00:00'` (decision D-1) |
| 2 | (none: code only) | `businessDay.ts` reads `Outlet.businessDayStartsAt` | Code rollback |
| 3 | `…_finance_permissions` (only if custom roles store permissions in the DB) | Map `finance.view` grants to the new narrow permissions | Additive mapping |
| 6 | `…_receipt_templates` | `ReceiptTemplate` (outlet, format 58/80/A4, active version), `ReceiptTemplateVersion` (immutable JSON config, createdBy), `TaxInvoice.templateVersionId` (nullable) | Additive |
| 7 | `…_forecasting` | `ForecastRun`, `ForecastLine` (material, horizon, quantity, confidence, explanation), `ForecastOverride` | Additive |
| 10 | `…_provider_payments` | Provider transaction fields on `Payment` and `Refund` (if missing), aggregator adapter config | Additive |
| 11 | `…_sync_v2` | `Device`, `SyncOperation` v2 (entity, version, op id), entity `version` columns on synced tables, tombstones | Additive |
| 12 | `…_export_storage` | `ExportJob.storageKey`, `expiresAt` | Additive |

## 4. Sequence allocation

| Identifier | Scope | Source | Gaps |
|---|---|---|---|
| Order id | Global | cuid | n/a |
| Invoice / credit note | Outlet × financial year | `InvoiceSequence` INVOICE / CREDIT_NOTE | Gapless (legal) |
| KOT number | Outlet (continuous) | `InvoiceSequence` KOT / "ALL" (V6; replaces global `kot_number_seq`) | Gap-free unless a committed order is cancelled |
| Customer token | Outlet × business day | `InvoiceSequence` ORDER_TOKEN / "YYYY-MM-DD" | Never reused; cancelled tokens retired |
| Payment provider ref | Provider | Provider | n/a |

## 5. Cross-provider consistency checks to add

- Counter concurrency (PostgreSQL READ COMMITTED and SERIALIZABLE paths; SQLite single writer).
- Business-date computation, using the same function on both.
- Decimal round-trip of money columns.
- Case-sensitive search: SQLite `LIKE` is case-insensitive for ASCII, while PostgreSQL `contains` is case-sensitive
  unless `mode: insensitive`. This matters for token search ("t17").
- Date/time columns: `now() AT TIME ZONE 'UTC'` vs `CURRENT_TIMESTAMP`. Already handled in the existing migrations;
  keep the pattern.
