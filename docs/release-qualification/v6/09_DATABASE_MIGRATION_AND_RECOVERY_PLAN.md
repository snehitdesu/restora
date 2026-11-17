# 09 — Database migration and recovery plan

## 1. Inventory at `4e181ea`

| Track | Count | Newest | Applied where |
|---|---|---|---|
| SQLite (desktop) | 51 | `20261116100000_auth06_password_scheme_marker` | RC.6 portable test: all 51 on a fresh database. RC.5 installs: older set (upgrade untested on packaged builds, OI-03) |
| PostgreSQL (hosted) | 41 | same | Production: 33 (through `20261112100000_password_recovery`). Staging: as of `561f2f6` |

The 8 pending production migrations are reviewed in `docs/deployment/ANTIDEPLOY_DEPLOY_LOG_2026-11-17.md` §2. Summary:

- None contains `DROP`, `DELETE` or `TRUNCATE`.
- Risky items:
  - `order_tokens` inserts one `InvoiceSequence` KOT row per outlet that has tickets. It collides if `kotseq_*` rows
    exist.
  - `cyclic_tokens` adds `NOT NULL` defaults to `Outlet`.
  - Short `ACCESS EXCLUSIVE` locks on `Kot`, `Printer` and `TaxInvoice`.
- Production holds no restaurant data yet, so lock windows are small. The rehearsal is still required.

## 2. Mechanisms

| Concern | Desktop | Hosted |
|---|---|---|
| Runner | `desktop/runtime/migrator.ts` at start, after a pre-migration backup | `scripts/hosted-migrate.mjs` (`migrate deploy`, advisory lock, direct endpoint). **Plus** Antideploy's own platform migrate step (INF-02) |
| Forbidden | — | `db push`, `migrate dev`, `migrate reset`, seeds (refused by the hosted Prisma config) |
| Transaction | Per migration | Per migration (Prisma) |
| Downgrade | Refused by the downgrade guard: an older build will not open newer data | **No down-migrations.** Rollback is forward-fix or restore |

## 3. Required rehearsals

| # | Rehearsal | Where | Status | Approval |
|---|---|---|---|---|
| D-1 | Fresh install, SQLite | CI `sqlite` job plus packaged first run | Packaged: PASS (51 applied, RC.6 S1). CI: not run on `4e181ea` | — |
| D-2 | **RC.5 → RC.6/RC.7 desktop upgrade with synthetic data** | Clean VM only | NOT TESTED (OI-03) | A-08 |
| D-3 | Fresh PostgreSQL 16/17 + synthetic 33 → 41 rehearsal + backup drill | CI `postgres` job | Implemented (`72d3d57`), never run on GitHub | CI run (A-02) |
| D-4 | **Restored copy of production 33 → 41** | New, empty, unserved database restored from a production backup | NOT RUN (no backup client; needs provider access) | **A-09** |
| D-5 | Desktop restore with transactional data | Clean VM | NOT TESTED (OI-13) | A-08 |
| D-6 | Migration failure recovery | D-4 copy: break a migration deliberately on the copy, confirm `migrate status` reports it and the app refuses to start | NOT RUN | with A-09 |

D-4 procedure: steps 1–7 of the deploy log §6. Pass criteria:

- 41 applied, "up to date";
- `migrate diff` empty;
- row counts unchanged except the new tables and one `KOT`/`ALL` `InvoiceSequence` row per outlet with tickets;
- every outlet has `tokenMode = CYCLIC`, range 1–30;
- duration recorded (the lock window).

## 4. Rollback strategy

| Situation | Action |
|---|---|
| Migration fails on deploy (hosted) | Prisma marks it failed and the app refuses to start. Restore service by rolling the app back to `872fefe` only if the database is still at 33. Otherwise forward-fix. Never `migrate resolve --rolled-back` against production without a written plan |
| Bad release after migrations applied | **Forward-fix.** A downgrade of the schema is not an application rollback |
| Data corruption | Restore the provider backup into a **new** database, verify, then repoint (16) |
| Desktop | Restore the pre-migration backup the app took. An older build refuses newer data by design |

## 5. Compatibility matrix

| Database state → / App ↓ | PG 33 | PG 41 |
|---|---|---|
| `872fefe` (prod now) | OK | **Untested.** Additive columns and tables only, but scrypt users get 401 after any RC.6 sign-in (AUTH-06) |
| RC.6 / RC.7 | Refuses until migrated (by design) | OK |

| Desktop data → / Build ↓ | RC.5 data | RC.6 data |
|---|---|---|
| RC.5 | OK | Refused (downgrade guard), OI-05 untested on packaged builds |
| RC.6 / RC.7 | Migrates with a pre-migration backup (OI-03 untested on packaged builds) | OK |
