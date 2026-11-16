# Staging release acceptance

| | |
|---|---|
| Date | 2026-11-16 |
| Status | **NOT DEPLOYED: awaiting approval.** This tree (AUTH-03..08 + AUTH-06 guard + T1 keyed rate-limit keys) has not been deployed anywhere. Re-checked 2026-11-16 (technical-qualification pass): 0 of 24 smoke tests run |
| Previous staging | Railway `restora-app-staging` + `restora-staging-db`, built from `dce09db` (pre-AUTH-03), 17/17 smoke (`docs/deployment/RESTORA_RAILWAY_STAGING_SMOKE_TESTS.md`). Historical only |
| Data | Synthetic only. Never the old Neon demo DB (`adprobe-migrate-test`), never production |

## 1. Pre-deployment gates

| # | Gate | Status | Evidence / action |
|---|---|---|---|
| G1 | Staging environment isolated (own app, own DB) | Ready (Railway) | Railway staging is separate; `RESTORA_DATABASE_ENVIRONMENT=staging` + `PRODUCTION_DATABASE_HOST` enforced on Railway by `env.ts` |
| G2 | Separate staging credentials | To confirm (Owner) | Different `AUTH_SECRET`, `CRON_SECRET`, `METRICS_TOKEN` from production |
| G3 | Disposable staging DB | Ready | `restora-staging-db`; confirm 0 orgs / 0 users before bootstrap (read-only check) |
| G4 | Env validated | Automatic | Server refuses to start otherwise |
| G5 | `RATE_LIMIT_STORE` set explicitly (`database`) | **Owner sets** | Staging refuses to start if unset (AUTH-03) |
| G6 | PostgreSQL migrations safe | **Needs the CI `postgres` jobs (16 and 17)** on this commit | `FINAL_DATABASE_QUALIFICATION.md`, `POSTGRESQL_PRODUCTION_QUALIFICATION.md` |
| G7 | Proxy configuration | Railway: measure with the same method as Antideploy (`PRODUCTION_ENVIRONMENT_AUDIT.md` §2) | NOT VERIFIED |
| G8 | HTTPS | Railway domain https | To verify in smoke S20 |
| G9 | Owner bootstrap safe | `npm run bootstrap:owner` refuses a non-empty DB; password via stdin | `tests/auth/bootstrap.test.ts` |
| G10 | Backup / restore available | `pg-backup` from an operator machine | `BACKUP_AND_DISASTER_RECOVERY.md` |
| G11 | Logging / monitoring | JSON logs in Railway; readiness probe | Configure the probe |
| G12 | Commit exists | **No**: the work is uncommitted | Owner approves commit + push |

## 2. Approval needed (exact action)

1. Commit the working tree on `engineering/mega` (file list in the final handover). Push the branch. Open a PR to
   `main` (CI runs everything; **do not merge**).
2. After CI is green: deploy that commit to Railway **staging** via the existing runbook
   (`docs/deployment/RESTORA_RAILWAY_DEPLOYMENT_RUNBOOK.md`), with `RATE_LIMIT_STORE=database` set first.

## 3. Smoke tests (run after approval; synthetic data)

| # | Test | Expected | Result |
|---|---|---|---|
| S1 | Startup | `hosted-migrate`: "migrations are up to date" (41 applied) | NOT RUN |
| S2 | Readiness | `/api/health/ready` 200 `{database: up, migrations: ok}` | NOT RUN |
| S3 | Owner bootstrap | Owner created once; second attempt refused | NOT RUN |
| S4 | Owner sign-in | 200; cookie set; `LOGIN` audit row | NOT RUN |
| S5 | Staff sign-in + PIN terminal | 200 / PIN accepted | NOT RUN |
| S6 | RBAC | Cashier → Owner-only API = 403 | NOT RUN |
| S7 | Session expiry | Idle timeout ends the session | NOT RUN |
| S8 | Session revocation | Revoke-everywhere → other browser 401 | NOT RUN |
| S9 | Device revocation | Revoked device credential → 401 | NOT RUN |
| S10 | POS | Order → bill → cash payment → closed | NOT RUN |
| S11 | KDS | KOT appears, status transitions | NOT RUN |
| S12 | Reservations | Create → arrive → seat | NOT RUN |
| S13 | Inventory | Sale deducts stock; adjustment recorded | NOT RUN |
| S14 | Procurement | RFQ → quote → PO | NOT RUN |
| S15 | Billing | Item-wise split + two tenders; overpayment refused | NOT RUN |
| S16 | Reporting | Daily sales match the orders placed | NOT RUN |
| S17 | Backup / restore | `pg-backup --verify-restore <scratch>` passes | NOT RUN |
| S18 | Error handling | Invalid payload → 422 generic; forced 500 → generic body, logged with request id | NOT RUN |
| S19 | Restart | Redeploy / restart → readiness returns; sessions survive | NOT RUN |
| S20 | Headers + cookies | CSP, HSTS, nosniff, `X-Frame-Options`; session cookie `HttpOnly; Secure; SameSite=Lax` (browser devtools) | NOT RUN |
| S21 | Rate limit | 11th failed sign-in for one email → 429 + `Retry-After` | NOT RUN |
| S22 | Spoofed XFF | Request with forged `X-Forwarded-For` does not change the resolved IP | NOT RUN |
| S23 | Origin | Cross-origin POST → 403 | NOT RUN |
| S24 | AUTH-06 guard | Readiness `ok` with 41 migrations; older staging build not redeployed | NOT RUN |

## 4. Recording each smoke test (fill in at execution; one block per S-number)

| Field | Value |
|---|---|
| Test ID | S1 … S24 |
| Preconditions | Commit SHA deployed; CI run id green; `RATE_LIMIT_STORE=database`; staging DB empty before S3; synthetic accounts only |
| Steps | Exact requests / clicks (no real credentials in the record) |
| Expected | As in §3 |
| Actual | Observed status codes / screens / log lines |
| Evidence | Screenshot, HAR excerpt, log line with request id, CI artifact |
| Status | PASS / FAIL / BLOCKED / NOT RUN |
| Defect reference | Issue id, or "—" |

Notes for this build:
- Deploying it starts fresh rate-limit counters once (T1: keys are now keyed by `AUTH_SECRET`); run S21 after the
  deploy has settled, not across it.
- If the staging database is PostgreSQL 17, S1/S2 also close `FINAL_DATABASE_QUALIFICATION.md` DB-12.
- All mandatory S-tests must PASS before production approval; none may be silently omitted.
