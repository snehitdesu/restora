# RESTORA V6 security plan

## 1. Baseline (existing, tested at `41fc796`)

These were tested in the 2026-11-13 run; they must be re-run at Stage 16.

- **Authentication and sessions.** Login, expiry, logout, several independent sessions per account, revocation when
  staff are deactivated, step-up password confirmation for sensitive actions, password reset tokens (single use,
  expiring), Owner recovery codes, support-authorized Owner recovery (signed by one support key).
  `tests/auth/*` (19 files).
- **Authorization.** A role-to-permission map (`rbac.ts`), with checks in services. There are route perimeter and
  authz sweep tests (69), an auth matrix (332) and a golden effective-permissions file.
- **Input.** zod plus `assertJsonBounds` on every body. Request-size caps. Rate limits (`rateLimit*.ts`, with DB-backed
  stores).
- **Headers.** CSP and security headers (SEC-HDR-001/002).
- **Webhooks.** HMAC verification (mock aggregator, Twilio signature); tenant binding (`webhook-tenant` test).
- **Secrets.** Provider credentials are encrypted at rest and decrypted only for the call. The desktop secret scan
  runs in `desktop:build`.
- **Append-only audit and ledger tables.**

## 2. V6 findings and work

| ID | Finding | Severity | Evidence | Work | Stage |
|---|---|---|---|---|---|
| SEC-V6-01 | The `scope.ts` header claims PostgreSQL RLS enforces tenancy. **No migration creates any policy.** Isolation is application-layer only | Medium. There is no known leak; the risk is that one forgotten `where` leaks across tenants | `grep CREATE POLICY prisma/postgres/migrations`: none | (a) Correct the comment now. (b) Add a static test that flags tenant-table queries outside `orgScope`/`outletScope`. (c) Evaluate RLS with `set_config('app.org', …)` per transaction as V6.1 defence in depth (not automatic: PgBouncer and Prisma pooling implications) | 2 |
| SEC-V6-02 (B-11) | Cashier holds `finance.view` (P&L, dues, statements, reconciliations) | High (least privilege) | `rbac.ts` CASHIER; a browser run got 200 on P&L | Inventory the cashier screens' API calls. Introduce narrow permissions (cash drawer operate, own shift close, payments list for own outlet). Remove `finance.view` from CASHIER. Update the golden file. Add a regression test that a cashier gets 403 on P&L, dues, statements, aging and reconciliation | 3 |
| SEC-V6-03 (ACC-D3) | Hosted KOT numbers shared across tenants leak order volume | Medium | `kot_number_seq` | Per-outlet counter (uncommitted) plus a two-restaurant test | 4 |
| SEC-V6-04 | Receipt template content is user-supplied text printed and previewed | Medium | New feature | Structured config only: no HTML or JS. Escape on the HTML preview; strip control bytes before ESC/POS (an injected ESC/GS could open the drawer or cut). Logo uploads limited by type and size and re-encoded. Statutory fields cannot be hidden | 6 |
| SEC-V6-05 | Sync / Cloud Mode adds a device-credential surface | High (when built) | Design | Device identity with revocable per-device tokens, op ids bound to device and org, server-side authorization of every replayed op as the acting staff member, rate limits | 11 |
| SEC-V6-06 | Durable export storage | Medium | B-15 | Private bucket, short-lived signed URLs, owner / permission check on issue, expiry, no PII in object keys | 12 |
| SEC-V6-07 | zod < 4.6.6 advisory | Low (mitigated) | `npm audit` | Keep the mitigation; upgrade deferred | — |
| SEC-V6-08 | Unknown-id detail pages (B-17) | Low (no data shown; confusing) | Route audit | Uniform not-found / forbidden pages; never reveal whether an id exists in another tenant (404 in both cases) | 14 |
| SEC-V6-09 | Support recovery key custody (B-05) | High (operational) | Unconfirmed | Owner confirms that the offline custody exists; documented in the runbook | Owner |

## 3. Tenant-isolation test plan (Stage 2)

- **Services.** For each module family, create two organizations. Act as org A against org B's ids and expect 404 (not
  403, so existence is not revealed). The existing `org-isolation` suite is extended to the V6 models (templates,
  counters, forecasts, devices, exports).
- **Sequences.** Counters and tokens of A must be unaffected by B's activity, on both databases.
- **Background jobs.** Each `JobRun` scope and outbox delivery acts with the owning org's context. Test that a job for
  A never reads B.
- **Exports and backups.** An export download link of A is refused for a session of B.

## 4. Permission model changes (Stage 3)

| Need | Current | V6 |
|---|---|---|
| Take payment | `payment.take` | unchanged |
| Operate own drawer session / own shift close | via `finance.view` (too broad) | **Done 2026-11-14 (increment 5):** no new permission was needed. Opening, cash in / out and closing a drawer already required `payment.take`; only the drawer list needed `finance.view`. The list now accepts `payment.take` and shows such a caller the outlet's open drawer and the sessions they opened; `finance.view` sees all |
| View finance reports, P&L, tax, dues, aging, statements, reconciliations | `finance.view` | Manager, Accountant, Owner only. **Done 2026-11-14:** `finance.view` removed from CASHIER; golden permissions file updated (4 lines removed, reviewed); `tests/api/cashier-least-privilege.test.ts` (403 on 16 finance reads; till day still completes) |
| Refund | step-up + refund permission | unchanged; re-verify the cashier has none |
| Customer PII view | `customer.view` | review: the cashier keeps name and phone for the order; exports of PII require `export.run` |
| Template edit | — | new `settings.receipts` (Owner, Admin) |
| Token prefix / business day | `outlet` update | `outlet.structure` (Owner / Admin), since it changes numbering |

## 5. Status of the V6 findings (2026-11-14)

| ID | Status | Evidence |
|---|---|---|
| SEC-V6-01 | (a) **done**: `scope.ts` header now states that isolation is application-layer only and that no RLS exists. (b) **done**: `tests/security/tenant-scope-static.test.ts`, a per-file ratchet over tenant-table Prisma calls (baseline: 674 unscoped-looking calls in 94 files out of 1,523; most are child rows looked up after a checked parent; a new unscoped call fails unless scoped or annotated `// tenant-scope: <reason>`). Behavioural proof added: `tests/security/cross-tenant.test.ts` (real foreign ids: 20 HTTP attempts all 404, step-up services NotFoundError, foreign rows unchanged). (c) RLS: **not started**, remains a V6.1 decision | tracker, increment 4 |
| SEC-V6-02 (B-11) | **Fixed** (increment 5) | tracker, increment 5 |
| SEC-V6-03 (ACC-D3) | **Fixed** in increments 2 and 3 (per-outlet KOT counter) | `90eec0f`, `42b810b` |
| SEC-V6-04..09 | Open; tracked under increments 8, 12, 14, 16 and Owner items | — |
