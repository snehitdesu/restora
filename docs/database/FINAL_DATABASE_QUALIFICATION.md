# Final database qualification

| | |
|---|---|
| Date | 2026-11-16 |
| Tree | `engineering/mega` @ `0e847bc` + uncommitted working tree |
| Detail / procedures | `POSTGRESQL_PRODUCTION_QUALIFICATION.md` (not repeated) |
| **Verdict** | **SQLite: qualified at L2 on this tree. PostgreSQL 16 and 17: NOT RUN** (no PostgreSQL on this PC; the CI path exists and now covers both versions, but requires an approved push / dispatch). Phase 2 is **not passed** |

## 1. Migration inventory

| Tree | Count | Newest |
|---|---|---|
| `prisma/migrations` (SQLite / desktop) | 51 | `20261116100000_auth06_password_scheme_marker` (untracked, new) |
| `prisma/postgres/migrations` (hosted) | 41 | same marker |
| Live Antideploy DB (2026-11-14, from the manifest; not re-read) | 33 applied | 8 pending: `business_day_rules`, `order_tokens`, `kot_round`, `printer_profile`, `receipt_templates`, `forecasting`, `cyclic_tokens`, `auth06_password_scheme_marker` |

No applied migration was edited (`tests/desktop/identity-freeze.test.ts` pins checksums of shipped migrations: passed).

## 2. Results on this tree

| ID | Check | Engine | Command | Result |
|---|---|---|---|---|
| DB-01 | SQLite drift | SQLite | `prisma migrate diff --from-migrations prisma/migrations --to-schema-datamodel prisma/schema.prisma --shadow-database-url <scratch> --exit-code` | **PASS** exit 0 |
| DB-02 | `tests/db` (concurrency: 20-way KOT burst, 30 simultaneous checkouts, constraints, ledger) | SQLite | `npx vitest run tests/desktop tests/db tests/ops` | **PASS** (in 444 passed / 12 skipped / 0 failed) |
| DB-03 | Migrator: ordering, checksums, newer-DB refusal, interrupted migration, AUTH-06 marker | SQLite | same run (`migrator`, `upgrade-restore`, `auth06-downgrade-guard`, `identity-freeze`) | **PASS** |
| DB-04 | Readiness: `database_newer_than_build`, unfinished migration → `failed`, DB down → `down`, no URL leak | engine-independent | `tests/ops/infrastructure.test.ts` | **PASS** |
| DB-05 | Tenant isolation | SQLite | `tests/domain/org-isolation`, `webhook-tenant`, `tests/api/security` | **PASS** |
| DB-06 | AUTH-03 rate limit: 40 parallel hits counted 1..40 exactly; 11th sign-in → 429 + `Retry-After`; fail closed on DB loss (503-class, no memory fallback on hosted); startup refuses `RATE_LIMIT_STORE≠database` on hosted | SQLite | `tests/api/rate-limit-store*.test.ts`, `tests/config/env-validation.test.ts` | **PASS** (L2) |
| DB-07 | Rate-limit keys keyed (T1) | — | `tests/api/rate-limit-key.test.ts` | **PASS** (6/6) |
| DB-08 | Auth ↔ DB: login, logout, session validation / expiry / revocation, owner recovery, bcrypt→scrypt upgrade, `AUTH_SECRET` rotation (sessions survive), device revocation | SQLite | `npx vitest run tests/auth` | **PASS** 629/629 |
| DB-09 | PostgreSQL 16: `migrate deploy` from empty, status, drift ×2, security subset, full suite | PG16 | CI `postgres (16)` | **NOT RUN** |
| DB-10 | PostgreSQL 17: same, plus Prisma compatibility | PG17 | CI `postgres (17)` (added this session) | **NOT RUN** |
| DB-11 | Rate limit on PostgreSQL (atomic `INSERT … ON CONFLICT … RETURNING` under 40-way load) | PG16/17 | in DB-09/10 full suite | **NOT RUN** |
| DB-12 | Application start + readiness on PG17 | PG17 | Not covered by the CI unit job. Covered on staging S1/S2 **if** the staging DB is 17, otherwise by a disposable PG17 run of `hosted-migrate` + `next start` | **NOT RUN** |
| DB-13 | Rehearsal of the 8 pending migrations on a restored copy of the production DB | PG17 | `docs/production-migration-preflight.md` | **NOT RUN** (needs Owner approval + backup) |

## 3. Design decision recorded: rate-limit key hashing (T1)

| Question | Answer |
|---|---|
| Was a keyed hash warranted? | Yes. `sha256(IPv4)` is reversible by enumerating 2^32 values; `sha256(email)` by hashing a list of addresses. Anyone able to read the shared `RateLimitWindow` table would learn who tried to sign in and from where, including addresses with no account |
| Design | `HMAC-SHA256(key = "restora-rate-limit-v1:" + AUTH_SECRET, message = policy ‖ 0x00 ‖ subject)`, stored as `policy:<hex>`. Domain-separated from every other use of `AUTH_SECRET` |
| Compatibility | All instances of a deployment share `AUTH_SECRET` → they share counts (AUTH-03 preserved). The key format and column are unchanged; no migration |
| Rotation / upgrade | Changing `AUTH_SECRET`, or deploying this change, starts new counters once. Windows are ≤ 1 h, so an attacker gains at most one fresh window. During a rolling deploy old and new instances count separately: ≤ 2× the limit for the overlap only |
| Storage exposure | Rows hold only `policy:<hmac>`, count and window; swept by housekeeping |
| Operational impact | None beyond the above. Desktop uses the memory store (no persistence) |

## 4. To pass Phase 2

1. Owner approves commit + push + PR (or a `qualification` dispatch). Record the `postgres (16)`, `postgres (17)` and
   `web-e2e-postgres` job results here with run ids.
2. DB-12: start the app against a disposable PG17 database (staging if it is 17) and record readiness `ready`.
3. DB-13 before the production deploy.
