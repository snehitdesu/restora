# RESTORA V6 architecture

This describes the system **as it is** at `41fc796`, plus the V6 additions and where they attach. It introduces no new
services or stack. V6 extends the existing modules.

## 1. Stack (from `package.json`, version 1.0.0-rc.6)

| Layer | Technology |
|---|---|
| Web app and API | Next.js 15.5 (App Router), React 19. 121 pages; 53 API route files that dispatch to routers in `src/server/api/router.ts` |
| Domain / services | TypeScript. Pure rules in `src/domain/*`; transactional services in `src/server/services/*` (103 modules) |
| Data | Prisma 6. **SQLite** (desktop, tests) and **PostgreSQL 16** (hosted, Neon via Antideploy). Two migration trees: `prisma/migrations` (44) and `prisma/postgres/migrations` (34). The PostgreSQL schema is generated from the SQLite one (`scripts/pg-schema.mjs`, gitignored output) |
| Desktop | Electron 44 (`desktop/`). Runs the same Next server on `127.0.0.1` against local SQLite; Windows printing through the driver |
| Hosted | Antideploy (`restora-website`): one server for the website and the restaurant app. `prisma migrate deploy` at release; `db push` refused by policy |
| Tests | Vitest 2 (`npm test`, `npm run test:pg`); Playwright (hosted E2E, acceptance, desktop E2E) |
| Validation | zod 3 behind `assertJsonBounds` |

## 2. Module map

```
src/domain/          pure rules: money (decimal), time / business day, GST, bill split, token
src/server/db/       Prisma client, scope.ts (tenant guard: orgScope / outletScope / AccessContext)
src/server/auth/     login, sessions, rbac.ts (role -> permission), reauth (step-up), recovery, staff PIN
src/server/api/      router, authBody, rate limits, guest router (public QR endpoints)
src/server/services/ business workflows: orders, kot, orderOps, payment, invoicing, bill, printing, inventory,
                     procurement, finance, growth, reservations, staff, exports, notifications, counters, ...
src/server/ops/      worker.ts (outbox retries, stuck-work recovery), scheduled.ts (JobRun once-per-day claims),
                     readiness, backup health
src/server/sync/     desktop <-> cloud online-order mirror (cloudClient, runner, mirror, device pairing)
src/integrations/    adapters: payment (SBI UPI, UPI emulator, mock), messaging (Twilio, mock), notification
                     (Resend), aggregator (mock), pos (Petpooja, mock), accounting (Tally, Zoho), sheets, printer
src/features/        screens (pos, kitchen, backoffice, billing, guest, mobile, ...)
```

## 3. Cross-cutting conventions already in place (V6 reuses them)

| Concern | Existing mechanism |
|---|---|
| Tenant scope | Every business row has `organizationId` (285 references in the schema) and usually `outletId`. Services build `where` clauses through `scope.ts`. **Application layer only:** there are no PostgreSQL RLS policies, despite a comment in `scope.ts` (security plan SEC-V6-01) |
| Authorization | `can(ctx, permission, outletId)` in services; the route perimeter and authz sweep tests; step-up `reauth` for sensitive actions |
| Transactions | `runInTx` (`services/_workflow.ts`): SERIALIZABLE with bounded retry; READ COMMITTED for new-order placement on PostgreSQL (`NEW_ORDER_TX`) |
| Idempotency | `Order.idempotencyKey` + `requestHash`; `services/idempotency.ts`; unique external refs (`Order(outletId, source, externalRef)`); `SyncOpReceipt` for sync ops |
| Side effects | After-commit outbox (`IntegrationDelivery`, `services/afterCommit.ts`), retried by `ops/worker.ts` with compare-and-set claims |
| Scheduled work | `JobRun` unique `(name, scope, run date)` claims; once per scope per day across instances |
| Money | Prisma `Decimal` and `domain/money.ts` (`D`, `money`) |
| Document numbers | `InvoiceSequence`: gapless per outlet, financial year and kind |
| Audit | `writeAudit` in each mutation; append-only triggers (4) on ledger / audit tables |
| Business day | `domain/time.ts` + `services/businessDay.ts`: outlet time zone, midnight boundary (see decision D-1) |
| Editions | `src/lib/edition.ts` switches; the desktop turns off features that need a public address |

## 4. V6 additions and where they attach

| V6 capability | Attaches to | Design summary |
|---|---|---|
| Customer token + per-outlet KOT counter | `counters.ts` (new) on `InvoiceSequence`; `orderToken.ts` (new) called from `kot.createKOTsForOrder` and `payment.settleOrderTx` | One counter row per outlet, kind and period; issued on confirmation; compare-and-set onto `Order`. Spec: `ORDER_TOKEN_NUMBERING_SPECIFICATION.md` (Stage 4) |
| Bill / receipt templates | `integrations/printer/escpos.ts` `Doc` model + `html.ts`; new `ReceiptTemplate` / `ReceiptTemplateVersion` models; snapshot reference on `TaxInvoice` | Structured JSON template rendered to the existing `Doc` line model, so preview and print share one renderer; A4 renderer added beside it (Stage 6) |
| Least-privilege finance | `auth/rbac.ts` | Split `finance.view` into narrow permissions (Stage 3) |
| Forecasting | new `services/forecast.ts` on sales history, recipes and the stock ledger; output to reorder / indents | Explainable statistical forecast with confidence and an honest "insufficient data" state (Stage 7) |
| Durable exports | `services/exportJobs.ts` already has a storage interface (`LocalExportStorage`) | Add an object-storage implementation behind it (Stage 12) |
| Hosted jobs while idle | `/api/cron` exists (`hostedOps`) | External scheduler calls `/api/cron`, which runs the same `JobRun` claims (Stage 12) |
| Desktop Cloud Mode and offline sync | `server/sync/*` (device identity, outbox with op ids, cursors, conflict marking) | Generalise the order mirror into an entity-by-entity operation log with versions (Stage 11). Never file-level DB merge |
| Provider adapters | `src/integrations/*` + `webhooks.ts` | Real Zomato / Swiggy / Razorpay adapters behind existing interfaces; live use gated by credentials (Stage 10) |

## 5. Known architectural constraints

1. **Two databases, one codebase.** Every behaviour that matters must be tested on both. The PostgreSQL schema is
   generated, so schema edits are made once in `prisma/schema.prisma` and migrations are written for each tree.
2. **SERIALIZABLE everywhere except new orders.** Any new hot row, such as a counter, read or written on SERIALIZABLE
   paths causes conflicts that `runInTx` retries on PostgreSQL. Concurrency tests on PostgreSQL are mandatory for such
   changes.
3. **The desktop has no public address.** QR, phone apps, webhooks and aggregators need hosted. Cloud Mode is the
   bridge.
4. **The hosted app idles.** Nothing time-based may rely on the in-process timer alone.
