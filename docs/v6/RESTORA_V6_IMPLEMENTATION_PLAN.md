# RESTORA V6 implementation plan

The order follows the prompt's stages, adjusted only where the code makes it necessary. The adjustments:

- **Stage 4 is brought forward** to start alongside Stages 2 and 3. Its work is half-built and uncommitted, so it is at
  risk while it stays uncommitted.
- **D-1 (business day) is handled first**, because it changes the token migration before that migration is committed.

## Increment backlog (in execution order)

| # | Increment | Stage | Priority | Done when |
|---|---|---|---|---|
| 1 | Business day: `businessDayStartsAt` default 00:00 (D-1); `domain/time` and `token` share one function; `businessDay.ts` honours the field | 2 / 4 | P0 | Domain tests pass on both providers |
| 2 | Token feature completion: POS, search, tracking, reports, sync wire; tests (section 4 of the test strategy); rewrite the TOK-GAP tests; `ORDER_TOKEN_NUMBERING_SPECIFICATION.md` | 4 | P1 | P0 token criteria L2 + L3 + L4 |
| 3 | KOT counter concurrency on PostgreSQL, including SERIALIZABLE round-sends. If retries are excessive, move the counter increment to a separate short transaction for KOT only (KOT numbers may then have gaps on rollback, which is acceptable for KOT; tokens stay transactional) | 4 | P0 | 20 + 20 concurrent, no failures |
| 3b | **KOT Printing Intelligence & Readability** (approved addition 2026-11-13; attached to increment 3, separate commit, no renumbering): print-time grouping of identical preparations within one KOT, round identification on later KOTs, a VOID print for printed tickets that are cancelled, readable 58/80 mm layout, non-ASCII fallback. Bills and receipts unchanged. Spec `KOT_PRINTING_INTELLIGENCE_SPECIFICATION.md`. Starts after increment 2 is committed | 4 / 13 | P1 | Spec section 7: 17 tests + receipt snapshot, SQLite + PostgreSQL |
| 3c | **Printer-aware print architecture, 58 mm and 80 mm** (approved addition 2026-11-13; separate commit after 3b, no renumbering): every print (KOT, receipt, bill, payment acknowledgment, test page) is laid out from the target printer's profile (`Printer.paperWidthMm` + characters per line), never a fixed width; both 58 mm (32 characters) and 80 mm (42/48) supported on ESC/POS and Windows transports; KOT, receipt and bill templates stay separate (KOT grouping and styling never reach customer documents). No new printer package without approval. Increment 8 (template editor) builds its 58/80 templates on this profile layer | 4 / 6 / 13 | P1 | KOT spec §8 criteria; payload + HTML preview tests at 32/42/48; receipt and bill output unchanged at existing widths |
| 4 | Fix the `scope.ts` RLS comment; static tenant-scope test | 2 | P0 | Test in the suite |
| 5 | B-11 Cashier least privilege | 3 | P0 | Cashier 403 matrix; till flow green |
| 6 | Hosted first-run / setup routes review; recovery-code redeem browser test | 3 | P0 | Browser test |
| 6b | **Authentication security acceptance (existing architecture)**, redefined by Owner decision 2026-11-16: Meet the authentication security acceptance matrix using RESTORA's existing authentication architecture. Better Auth was evaluated and rejected because its session-token storage and session-validation model do not satisfy RESTORA's security requirements (`BETTER_AUTH_INTEGRATION_AUDIT_2026-11-16.md`: OQ-1 raw session tokens at rest, OQ-4 no session-validation veto). No Better Auth package is installed; RESTORA keeps its authentication, sessions, password hashing (AUTH-06), device credentials and all security tests. Qualification: `docs/security/AUTHENTICATION_FINAL_SIGNOFF_2026-11-16.md` | 3 / 11 | P0 | `AUTHENTICATION_SECURITY_ACCEPTANCE_MATRIX.md` rows (as re-scoped 2026-11-16) verified on SQLite, PostgreSQL, browser and desktop, each row PASS or explicitly BLOCKED / NOT RUN with its reason |
| 6b (superseded 2026-11-16, historical) | ~~**Better Auth: unified authentication** (mandatory V6 requirement, queued 2026-11-14; attached to increment 6, the authentication increment; separate commits; no renumbering).~~ Original definition kept for the record. Two gates: **(A) assessment**, the four documents required by the master prompt (`BETTER_AUTH_ARCHITECTURE_ASSESSMENT.md`, `BETTER_AUTH_MIGRATION_PLAN.md`, `UNIFIED_IDENTITY_ARCHITECTURE.md`, `AUTHENTICATION_SECURITY_ACCEPTANCE_MATRIX.md`): documents only, no package, may run as a non-disruptive workstream; **(B) Owner approval** of the recommendation and the package list; then **(C) implementation**: email/password, password recovery, session lifecycle and revocation, device sessions, CSRF / trusted origins, rate limiting, existing-account compatibility (bcrypt hashes), SQLite + PostgreSQL. RESTORA keeps authorization (roles, grants, outlet / restaurant isolation), staff PIN terminal sessions, step-up re-auth, idle timeout and Owner recovery unless the assessment shows Better Auth covers them. Desktop sign-in through Cloud Mode depends on increment 16 | 3 / 11 | P0 | Assessment approved; `AUTHENTICATION_SECURITY_ACCEPTANCE_MATRIX.md` rows verified on SQLite, PostgreSQL, browser and desktop. Installing the package does not count |
| 7 | Payment hardening: concurrent cashiers (PostgreSQL), split rounding property tests | 5 | P0 | Tests |
| 8 | Bill and receipt template editor (spec, models, renderer, A4, admin page, snapshots) | 6 | P1 | Template criteria |
| 9 | ACC-D4 Roster investigation (non-minified PostgreSQL build, loop) | 8 | P1 | Root cause + regression |
| 10 | Forecasting | 7 | P1 | Forecast criteria |
| 11 | UNVERIFIED rows → browser tests (B-21 and the inventory list) | 7 / 8 / 9 / 14 | P1 | Rows promoted |
| 12 | B-17 not-found handling | 14 | P1 | Route sweep |
| 13 | Growth reversal checks (coupon / loyalty / referral on refund) | 9 | P1 | Tests |
| 14 | Durable exports + external cron design (code; activation needs the Owner) | 12 | P1 | Tests with a storage double |
| 15 | Razorpay adapter re-enable behind sandbox (D-2); aggregator pipeline hardening | 10 | P2 | Contract tests; sandbox once keys exist |
| 16 | Desktop Cloud Mode + sync v2 (own design docs first) | 11 | P1 | `DESKTOP_CLOUD_ACCEPTANCE.md` |
| 17 | Hardware checklist refresh | 13 | P2 | Checklist |
| 18 | Final testing, readiness, handover | 16 / 17 | — | Reports |

## Increment status

| # | Status | Commit | Evidence |
|---|---|---|---|
| 1 | VERIFIED | `1a682d4` | `RESTORA_V6_EXECUTION_TRACKER.md` evidence log |
| 2 | VERIFIED | `90eec0f` (docs for 3b/3c: `24659fe`) | SQLite full suite 3,532 passed; PostgreSQL 170 files (the one failure is the round-send test moved to increment 3); browser 159/159 |
| 3 | VERIFIED | `42b810b` | KOT number outside the order transaction on PostgreSQL (dedicated 2-connection pool). PostgreSQL: 20/20 concurrent round-sends (was 19/20), 170 files 0 failed, schema diff clean; SQLite full suite 3,533 passed |
| 3b | VERIFIED (L2 + L3; L7 paper pending hardware) | `8bb7e91` | tsc 0; SQLite full suite 3,570 passed / 0 failed; PostgreSQL 172 files 2,473 passed / 0 failed, fresh migrate + `migrate diff` clean; production build + browser 159/159; receipts / bills / payment acknowledgments byte-identical (SHA-256 at 32/42/48) |
| 3c | VERIFIED (L2 + L3 + browser regression; L7 paper pending hardware) | `9d2fe33` | Printer profiles, `Printer.kotDoubleSize`, KOT-D6 routing; SQLite full suite + targeted 18; PostgreSQL 182 files 0 failed, migrate diff clean; browser 159 passed |
| 4 | VERIFIED (L2 + L3) | `6bd7b96` | `scope.ts` truthful; static ratchet; cross-tenant record tests (20 HTTP attempts 404) on both databases. RLS: not in place (V6.1 decision) |
| 5 | VERIFIED (L2 + L3 + L4) | `6934bbf` | Cashier 403 on 16 finance reads, till day completes; golden file reviewed; REFUND-001 / DEV-003 browser updated and passing |
| 6 | VERIFIED (L2 + L4) for the engineering scope | `60388e9` | Concurrent first run → one Owner; OWNREC-001/002 browser 7/7. Hosted Owner bootstrap (B-01) remains the Owner's action |
| 7 | VERIFIED (L2 + L3) | `c8e0d6b` | 8-till race, split-share race, remainder race; 4,500 seeded split cases; existing payment-balance / payment-hardening / split-billing on PostgreSQL |
| 6b | REDEFINED 2026-11-16 (Owner decision: keep existing authentication; Better Auth rejected). Qualification IN PROGRESS: see sign-off report for PASS / FAIL / BLOCKED / NOT RUN per item | AUTH-01/02 `a0188ec`; AUTH-03..08 uncommitted (awaiting approval) | Gate A answered OQ-1 (raw session tokens) and OQ-4 (no validation veto) from `better-auth@1.7.25` source: `BETTER_AUTH_INTEGRATION_AUDIT_2026-11-16.md`. Earlier gate-A documents kept as history. `docs/security/AUTHENTICATION_FINAL_SIGNOFF_2026-11-16.md` |
| 8 | TESTED (L2 + L3 + L4) | `e0321f3` | Templates 58 / 80 / A4, versions, invoice snapshot, editor; golden receipts unchanged |
| 9 | IN PROGRESS (not reproduced) | — | Static review clean; 36 dev-build loads on PostgreSQL incl. slow APIs: 0 console errors. Root cause not established |
| 10 | TESTED (L2 + L3 + L4) | `07c6ede` | Model, service, overrides, MAPE / WAPE, draft indents, screen |
| 11 | IN PROGRESS: 10 rows promoted with passing browser specs | `6ebfe62`, `5288b3a`, `108a0fb`, `aa1965f`, `28efb51`, `a4127ed` | ~13 inventory rows remain Unverified (matrix INC-11) |
| 12 | VERIFIED (L2 + L4) | `e164ed5`, `ff4cd86`, `a4127ed` | The sweep found 3 real gaps (stock, menu item, customer API 200/null); all fixed; 17 routes pass |
| 13 | TESTED (L2 + L3) | `0793879` | Reversal once under concurrency; D-4 recorded |
| 14 | TESTED (L2 + L3 for exports; S3 with a double) / activation BLOCKED | `5c542b1` | Bucket + scheduler are Owner / hosting items |
| 15 | EXPLICITLY EXCLUDED | — | **EXPLICITLY EXCLUDED** from V6 execution by the Owner (2026-11-14): not implemented, Razorpay checkout stays retired, provider activation unchanged, D-2 not pursued; not a prerequisite for any other increment. Existing Razorpay signature / webhook tests are unchanged and keep running |
| 16 | Desktop Cloud Mode TESTED (L5, unpacked build); Sync V2 BLOCKED | `a5f75eb`, `3ce2725` | Cloud E2E 4/4; Sync V2 needs per-device numbering decided by the Owner and a tax reviewer; clean-VM qualification pending |
| 17 | DONE as a document (`HARDWARE_QUALIFICATION_CHECKLIST.md`); physical run BLOCKED | — | Devices |
| 18 | IN PROGRESS | — | Readiness matrix, handover; external gates open |
| 3 (residual) | FIXED | `97ea625` | Kitchen sends queue per outlet; PostgreSQL loop 5 × 26/26, 0 serialization failures |
| OBS-V6-01 | VERIFIED (L2 + L3) | `5bfd7c8` | PostgreSQL: 17 commit-time pivots, 0 db_error lines |

## Commit policy

- One focused commit per increment, authored with the env-var identity copied from the previous commit (the git
  config is not changed).
- No push, merge or deploy without the Owner's explicit authorization.
- The 5 unpushed commits plus the V6 commits stay local until the Owner authorizes a push.
