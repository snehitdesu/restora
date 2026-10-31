# RESTORA — Engineering Master Checklist: Traceability Matrix

_Started 2026-10-30 on branch `engineering/mega` (worktree `restora-worktrees/mega-engineering`, base `8b4e7f9`,
the same commit as the RC.5 branch `fix/windows-release-gates`). Every row below is one requirement of the mission
checklist. Status vocabulary (exactly these words):_

- **VERIFIED COMPLETE** — behaviour implemented AND a named automated test or executed check passed **in this engineering
  pass** (run recorded in `TEST_EVIDENCE.md`). Claims inherited from earlier reports are *not* enough.
- **IMPLEMENTED BUT UNVERIFIED** — code and (usually) tests exist, earlier reports say they passed, but the test has not
  been re-run in this pass, or it only ran on one engine / in jsdom.
- **PARTIALLY IMPLEMENTED** — part of the requirement exists; the gap is named.
- **BROKEN** — reproduced defect (also in `BUG_REGISTER.md`).
- **MISSING** — nothing in the repository implements it.
- **BLOCKED** — needs something outside this workspace (credentials, hardware, approvals, a person); see `BLOCKERS.md`.
- **NOT APPLICABLE** — with the reason.

Severity: P0 money / data loss / security; P1 offline, DB integrity, auth, backup, release-critical; P2 workflows,
observability, performance, coverage; P3 shared-device auth, premium, integrations, multi-outlet; P4 AI, optional, commercial.

Columns: ID · Requirement · Existing implementation (files / functions) · Initial status · Sev · Deps · Planned change ·
Implementation status · Tests · Evidence (see `TEST_EVIDENCE.md` run ids) · Final status · Remaining blockers.

Legend for the evidence column: `E-nn` = a run recorded in `TEST_EVIDENCE.md`; `DOC` = documented only in an earlier
report (not re-run here); `—` = none.

**Honesty override (2026-10-31 checkpoint):** Evidence ids in `TEST_EVIDENCE.md` are the source of truth. A row whose Final cell still says VERIFIED COMPLETE from an earlier draft is overridden by this table when they disagree. Status words for this checkpoint: VERIFIED, PARTIALLY VERIFIED, BLOCKED, DEFERRED. Counts across batches are not one regression run.

| Topic | Status | Evidence | What that does not prove |
|---|---|---|---|
| Zod bounds | VERIFIED as a mitigation; advisory remains | E-14, E-17 (35: json-bounds 4, Resend 13, webhook-tenant 18) | Does not clear GHSA-mrhx-c7xc-m3w5. Zod stays 3.25.76. |
| PostCSS 8.5.32 / deepmerge-ts 8.0.2 | VERIFIED resolution. Production build compiled. | Installed tree: Next 15.5.28 still *declares* `postcss@8.4.31`, but `node_modules/next/node_modules/postcss` is **absent** and Next resolves `postcss@8.5.32`. `deepmerge-ts@8.0.2` is installed; `@prisma/config@6.19.3` still declares `7.1.5` and the override replaces it. Zod **3.25.76**. E-19: `next build` exit 0. | The build does not, by itself, prove the nested PostCSS copy is gone. The filesystem check does. Zod advisory remains. |
| E-08 analytics / reports / infra | VERIFIED for the named unit files | E-08: 173 passed after `EXPECTED_MIGRATION` was corrected | Not a hosted analytics drill. |
| E-10 desktop unit | VERIFIED for `tests/desktop` | E-10: 122 passed, 1 skipped (POSIX path on Windows) | Packaged `desktop:verify`, installer, and hardware are BLOCKED. |
| E-13 performance | PARTIALLY VERIFIED | E-13a: `guest-order-statements` **2 passed**. Load and latency not run. | 2026-10-20 lab numbers in `docs/performance-and-load-test.md` are not a re-run of this branch. A statement count is not a capacity claim. |
| E-16 / B-09 headed lock | PARTIALLY VERIFIED | E-16: unenrolled `/lock` only. E-21: user-performed manual pass on `http://127.0.0.1:4017` (not an automated test). Observed: enrollment, wrong-PIN rejection, correct-PIN unlock, staff switch with the order kept, disabled-staff removal, and after revoking **Test Till 1** the lock screen said “This device is not set up as a till” and offered password sign-in. | Not observed: lockout thresholds, opening a protected route while locked, or a revoke ending a PIN session in another browser. |
| Staff PIN schema | PARTIALLY VERIFIED | SQLite `migrate diff` E-06b empty. Fresh SQLite `migrate deploy` exit 0 (E-19, E-20). PG file written. PostgreSQL tools are not installed (`psql`, `pg_ctl`, `initdb`, Docker, Program Files\PostgreSQL all absent). | Not a PostgreSQL apply. Not installed-desktop qualification. |

Webhook order, checked in source (`webhookTenant.ts`): `JSON.parse` runs first so the tenant secret can be selected; `verifyWebhook` then HMACs the original raw bytes; Zod runs only after a valid signature, and `assertJsonBounds` runs before that Zod parse. An invalid signature does not reach Zod. It is not rejected before `JSON.parse`.

---

## WS01 — Core correctness

| ID | Requirement | Existing implementation | Initial | Sev | Deps | Planned change | Impl. | Tests | Evidence | Final | Blockers |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 01-01 | Race conditions on money / stock / booking writes | `keyedLock.ts` (per-order lock), SERIALIZABLE tx + retry (`_workflow.ts`), compare-and-set on payment status (`payment.ts`), `ReservationSlot` unique lock | IMPLEMENTED BUT UNVERIFIED | P0 | — | Re-run race suites; PG interleaving stays deferred (one SQLite writer) | done | `payment-balance`, `payment-hardening`, `reservation-concurrency`, `idempotency-refunds`, `inventory-procurement` (concurrent GRN / issues) | E-03, E-04 | VERIFIED COMPLETE (SQLite); PG DEFERRED | PG race run needs a local cluster (`BLOCKERS.md` B-07) |
| 01-02 | Duplicate operations (retries) | `Idempotency-Key` on orders / rounds / payments / refunds / GRNs / transfers / wastage / expenses / drawer (`idempotency.ts`, `Order.idempotencyKey+requestHash`) | IMPLEMENTED BUT UNVERIFIED | P0 | — | Re-run | done | `idempotency-refunds`, `pos-backend`, `inventory-procurement`, `finance-p4` | E-03, E-04 | VERIFIED COMPLETE | — |
| 01-03 | Deadlocks / DB contention | SQLite: single writer + 5 s busy timeout + queued write path (kitchen poll fix 2026-10-20); PG: SSI retry in `_workflow.ts` | IMPLEMENTED BUT UNVERIFIED | P1 | — | None (no reproducible contention defect found; load test exists `scripts/ops/load-test.mjs`) | — | load test (not run here) | DOC | IMPLEMENTED BUT UNVERIFIED | load run on a staging DB (B-08) |
| 01-04 | Invalid state transitions | Transition tables: `KOT`, `EXPORT_TRANSITIONS`, `RECIPE_VERSION_TRANSITIONS`, order / PO / GRN / transfer / count state machines in `_workflow.ts` | IMPLEMENTED BUT UNVERIFIED | P0 | — | Re-run state-machine suites | done | `workflows`, `kot-lifecycle-timestamps`, `order-ops`, `export-lifecycle` | E-05 | VERIFIED COMPLETE | — |
| 01-05 | Partial writes / transaction boundaries | Services own `$transaction`; ledger + audit written in the same tx; gateway calls moved OUTSIDE the tx (Batch 1, `GatewayRefund`) | IMPLEMENTED BUT UNVERIFIED | P0 | — | Re-run | done | `gateway-refunds`, `payment-hardening` | E-03 | VERIFIED COMPLETE | — |
| 01-06 | Missing validation | Zod at every service boundary; body cap 1 MB; numeric overflow → 422 | IMPLEMENTED BUT UNVERIFIED | P1 | — | Re-run route negative tests | done | `routes`, `finance-routes`, `inventory-routes`, `decimal-precision` | E-06 | VERIFIED COMPLETE | — |
| 01-07 | Silent exceptions | `fail()` maps typed errors; 5xx counted (`metrics`), `recordServerError`; main-process rejections logged (desktop, Batch 2) | IMPLEMENTED BUT UNVERIFIED | P1 | — | None | — | `routes` error mapping; `tests/desktop/*` | E-06 | IMPLEMENTED BUT UNVERIFIED | — |
| 01-08 | Business invariants stated explicitly | `financialIntegrity.ts` (9 stored-state rules), `ARCHITECTURE.md` idempotency layers, `docs/payment-safety.md` | IMPLEMENTED BUT UNVERIFIED | P0 | — | Catalogue the invariants in `ARCHITECTURE_MAP.md` §Invariants | done | `payment-hardening` PH-integrity | E-03 | VERIFIED COMPLETE | — |
| 01-09 | Property-based tests | None (no fast-check dependency) | MISSING | P2 | — | Not added this pass: "no unnecessary dependencies"; parity tests (`estimate ↔ server totals`) and boundary sweeps cover the money math | — | — | — | PARTIALLY IMPLEMENTED (deterministic boundary sweeps only) | decision: add `fast-check` dev-dep? (DECISION_LOG D-04) |
| 01-10 | Clock-source mismatch (`@default(now())` vs JS clock) | Fixed site by site for KOT, recipe, procurement (RC.5 F3/F4/F9/F10) | PARTIALLY IMPLEMENTED | P1 | — | Audit remaining read sites comparing an engine stamp with `new Date()` (this pass: see BUG-01) | audit done | — | E-09 | PARTIALLY IMPLEMENTED | remaining sites listed in BUG-01; low severity |

## WS02 — Financial correctness

| ID | Requirement | Existing implementation | Initial | Sev | Deps | Planned change | Impl. | Tests | Evidence | Final | Blockers |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 02-01 | A payment is never applied twice | payment idempotency key (actor+order+hash), compare-and-set SUCCESS, webhook `WebhookEvent(provider,eventId)` unique | IMPLEMENTED BUT UNVERIFIED | P0 | — | Re-run | done | `payment-balance`, `idempotency-refunds`, `webhooks-reconciliation` | E-03 | VERIFIED COMPLETE | — |
| 02-02 | Successful payments never exceed payable | balance re-check in the settling tx; repricing refuses below collected | IMPLEMENTED BUT UNVERIFIED | P0 | — | Re-run | done | `payment-balance` (concurrent, splits, partials, over-balance capture) | E-03 | VERIFIED COMPLETE | — |
| 02-03 | Refunds never exceed refundable | `refundPayment` caps, concurrent refunds raced | IMPLEMENTED BUT UNVERIFIED | P0 | — | Re-run | done | `payment-hardening`, `gateway-refunds` | E-03 | VERIFIED COMPLETE | — |
| 02-04 | Failed / pending never shown as verified | status model PENDING / SUCCESS / FAILED / REFUNDED / PARTIAL; `listOrders.paid` counts SUCCESS+PARTIAL only | IMPLEMENTED BUT UNVERIFIED | P0 | — | Re-run | done | `payment-hardening` PH5, `bill-printing` | E-03 | VERIFIED COMPLETE | — |
| 02-05 | Ledger entries consistent with business tx | invoices + credit notes in the payment tx (`invoicing.ts`), `findFinancialViolations` | IMPLEMENTED BUT UNVERIFIED | P0 | — | Re-run | done | `finance-p4`, `payment-hardening` | E-03 | VERIFIED COMPLETE | — |
| 02-06 | Retried requests never duplicate financial effects | see 01-02 | IMPLEMENTED BUT UNVERIFIED | P0 | — | Re-run | done | same | E-03 | VERIFIED COMPLETE | — |
| 02-07 | Decimal / minor-unit arithmetic | `src/domain/money.ts` (2 dp half-up), Prisma Decimal, PG precision classes | IMPLEMENTED BUT UNVERIFIED | P0 | — | Re-run | done | `decimal-precision`, `finance-p4` sub-paisa refusal | E-06 | VERIFIED COMPLETE | — |
| 02-08 | Split payments / concurrent payments | `split-billing.ts`, equal-share labels held by one payment | IMPLEMENTED BUT UNVERIFIED | P0 | — | Re-run | done | `split-billing`, `guest-split-reorder` | E-03 | VERIFIED COMPLETE | — |
| 02-09 | Partial & full refunds, reversals, cancellation rules | `payment.ts`, `orderOps.ts` cancel refuses while money held | IMPLEMENTED BUT UNVERIFIED | P0 | — | Re-run | done | `payment-hardening`, `order-ops`, `finance-p4` reversal | E-03, E-05 | VERIFIED COMPLETE | — |
| 02-10 | Webhook idempotency / conflicting events | `webhooks.ts`: dedupe by event id, captured-after-failed recovery, capture on an order paid another way → anomaly | IMPLEMENTED BUT UNVERIFIED | P0 | — | Re-run | done | `webhooks-reconciliation`, `idempotency-refunds`, `webhook-tenant` | E-03, E-07 | VERIFIED COMPLETE | — |
| 02-11 | Late payment handling | `paymentRecovery.ts` (pending-payment worker), late UPI payment held for staff (send or refund) | IMPLEMENTED BUT UNVERIFIED | P1 | — | Re-run | done | `payment-recovery`, `upi-checkout-flow` | E-03 | VERIFIED COMPLETE | — |
| 02-12 | Cash / UPI / card / mixed | counter payments without a gateway; cashier-attested vs bank-verified distinguished (`verifiedBy` / "Received — confirm" resolves PENDING) | IMPLEMENTED BUT UNVERIFIED | P0 | — | Re-run | done | `pos-backend`, `payment-balance` | E-03 | VERIFIED COMPLETE | — |
| 02-13 | Invoice numbering (gapless, FY, credit notes) | `invoicing.ts` | IMPLEMENTED BUT UNVERIFIED | P0 | — | Re-run | done | `finance-p4` | E-03 | VERIFIED COMPLETE | — |
| 02-14 | GST / tax (CGST/SGST, after discount, GSTIN checksum) | `invoicing.ts`, `src/domain/tax*` | IMPLEMENTED BUT UNVERIFIED | P0 | — | Re-run | done | `finance-p4`, `qr-transaction` bill breakdown | E-03 | VERIFIED COMPLETE | — |
| 02-15 | Discounts & service charges; per-role discount limits | `orderDiscountPolicy.ts` enforced 5/20/100 %; split / voided-line / negative open-item bypasses fixed | IMPLEMENTED BUT UNVERIFIED | P0 | — | Re-run | done | `discount-policy`, `discount-policy-routes` | E-03 | VERIFIED COMPLETE | service charge: not modelled as a separate line (DECISION_LOG D-05) |
| 02-16 | Settlement reconciliation | `reconciliation.ts` (PAYMENTS / POS / GATEWAY / AGGREGATOR / VENDOR) | IMPLEMENTED BUT UNVERIFIED | P1 | — | Re-run | done | `webhooks-reconciliation` | E-03 | VERIFIED COMPLETE (mock gateway); real settlement feed BLOCKED | B-01 (no live gateway) |
| 02-17 | Cashier shift accounting | `moneyDesk.ts`, cash drawer, day lock, daily closing blockers | IMPLEMENTED BUT UNVERIFIED | P1 | — | Re-run | done | `finance`, `finance-p4`, `money-desk*` | E-03 | VERIFIED COMPLETE | — |
| 02-18 | Provider outages & retries | bounded backoff (`phase7-units`), `GatewayRefund` UNKNOWN / FAILED / retry-when-idempotent | IMPLEMENTED BUT UNVERIFIED | P1 | — | Re-run | done | `gateway-refunds`, `upi-direct-bank` timeout / 5xx | E-03 | VERIFIED COMPLETE (emulator) | — |
| 02-19 | Financial report traceability | reports read confirmed refunds only; analytics net to zero on full refund | IMPLEMENTED BUT UNVERIFIED | P1 | — | Re-run | done | `analytics-p5`, `reports` | E-08 | VERIFIED COMPLETE | — |
| 02-20 | SBI UPI not claimed live | `sbi_upi` adapter fails closed; `docs/sbi-upi-integration.md` | VERIFIED (by design) | P0 | — | None | — | `upi-direct-bank` "SBI adapter refuses everything" | E-03 | BLOCKED (external) | B-01 |

## WS03 — Inventory, procurement, recipes

| ID | Requirement | Existing implementation | Initial | Sev | Deps | Planned change | Impl. | Tests | Evidence | Final | Blockers |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 03-01 | Stock ledger correctness (append-only, derived balances) | `InventoryLedger` single writer (`appendLedger`), DB triggers refuse UPDATE/DELETE | IMPLEMENTED BUT UNVERIFIED | P0 | — | Re-run | done | `append-only`, `invariants`, `inventory-procurement` | E-04, E-06 | VERIFIED COMPLETE | — |
| 03-02 | Ingredient consumption exactly once | `orderConsumption.ts`, `sourceRef` unique + `Order.stockConsumed` | IMPLEMENTED BUT UNVERIFIED | P0 | — | Re-run | done | `flows`, `inventory-procurement` (variant factor, modifiers once) | E-04 | VERIFIED COMPLETE | — |
| 03-03 | Recipe / BOM, sub-recipes, cycles, versions, effective dates | `recipe.ts`, `src/domain/recipe` | IMPLEMENTED BUT UNVERIFIED | P1 | — | Re-run | done | `recipes`, `recipe-cycle` | E-04 | VERIFIED COMPLETE | — |
| 03-04 | Unit conversions & quantity precision | `Unit`, `UnitConversion`, material-specific factors; qty 4 dp | IMPLEMENTED BUT UNVERIFIED | P1 | — | Re-run | done | `inventory-procurement` (crate→kg), `master-data` | E-04 | VERIFIED COMPLETE | one-directional lookup noted in PROJECT_STATUS (BUG-02, low) |
| 03-05 | Negative stock handling | shortage refusal / concurrent issues; forecasting clamps negatives | IMPLEMENTED BUT UNVERIFIED | P1 | — | Re-run | done | `inventory-procurement` shortages | E-04 | VERIFIED COMPLETE | — |
| 03-06 | Simultaneous stock updates / duplicate deductions | ledger uniqueness + keyed lock; concurrent GRN posting test | IMPLEMENTED BUT UNVERIFIED | P0 | — | Re-run | done | `inventory-procurement` | E-04 | VERIFIED COMPLETE | — |
| 03-07 | Wastage, spoilage, adjustments (reason, threshold, approval) | `wastage.ts`, `stockOps.ts` | IMPLEMENTED BUT UNVERIFIED | P1 | — | Re-run | done | `production-wastage`, `inventory-procurement` | E-04 | VERIFIED COMPLETE | — |
| 03-08 | Physical counts, variance, overlap with sales | count freeze → sheet → review → approve; variance report | IMPLEMENTED BUT UNVERIFIED | P1 | — | Re-run; adversarial #11 | done | `workflows`, `variance*` | E-04 | VERIFIED COMPLETE | — |
| 03-09 | Transfers (dispatch / receive, carried cost) | `inventory.ts` | IMPLEMENTED BUT UNVERIFIED | P1 | — | Re-run | done | `workflows`, `inventory-procurement` | E-04 | VERIFIED COMPLETE | — |
| 03-10 | PO → GRN → bill → payment, partial deliveries, three-way match, duplicate vendor invoice | `procurement.ts`, `vendorFinance.ts` | IMPLEMENTED BUT UNVERIFIED | P1 | — | Re-run; adversarial #10 | done | `inventory-procurement`, `finance-p4` | E-04 | VERIFIED COMPLETE | — |
| 03-11 | Supplier returns | Rejected goods on GRN; no separate debit-note document | PARTIALLY IMPLEMENTED | P2 | — | Not built this pass (needs a product decision on debit notes) | — | — | — | PARTIALLY IMPLEMENTED | D-06 |
| 03-12 | Vendor advances, aging, statements | `vendorFinance.ts` | IMPLEMENTED BUT UNVERIFIED | P1 | — | Re-run | done | `finance-p4` | E-03 | VERIFIED COMPLETE | — |
| 03-13 | Supplier pricing history, RFQ | `supplierPrices.ts`, `rfq.ts` | IMPLEMENTED BUT UNVERIFIED | P2 | — | Re-run | done | `rfq`, `supplier-prices*` | E-04 | VERIFIED COMPLETE | — |
| 03-14 | Yields, portion costing, actual vs theoretical | `recipe.ts` costing, `variance.ts`, `departmentCosting.ts` | IMPLEMENTED BUT UNVERIFIED | P2 | — | Re-run | done | `recipes`, `analytics-p5` | E-04 | VERIFIED COMPLETE | — |
| 03-15 | Batch / expiry, FIFO/FEFO | batches on GRN, `expiry.ts` list; costing is weighted average, not FIFO | PARTIALLY IMPLEMENTED | P2 | — | Keep weighted average (documented decision); FEFO is advisory via expiry list | — | `expiry*` | DOC | PARTIALLY IMPLEMENTED | D-07 |
| 03-16 | Reorder calculations, replenishment alerts | `reorder.ts`, `replenishmentAlerts.ts` | IMPLEMENTED BUT UNVERIFIED | P2 | — | Re-run | done | `reorder`, `replenishment*` | E-04 | VERIFIED COMPLETE | — |

## WS04 — POS and kitchen operations

| ID | Requirement | Existing implementation | Initial | Sev | Deps | Planned change | Impl. | Tests | Evidence | Final | Blockers |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 04-01 | Dine-in / takeaway / delivery / QR flows | `orders.ts`, `pos.ts`, `guestOrdering.ts` | IMPLEMENTED BUT UNVERIFIED | P0 | — | Re-run | done | `pos-backend`, `qr-transaction`, E2E `pos`, `qr-transaction` | E-05 | VERIFIED COMPLETE (service); browser E2E NOT RUN here | B-09 |
| 04-02 | Tables, transfers, merges, split billing | `orderOps.ts` move / merge / split; refuse when money held | IMPLEMENTED BUT UNVERIFIED | P0 | — | Re-run | done | `order-ops`, `split-billing` | E-05 | VERIFIED COMPLETE | — |
| 04-03 | KOT create / modify / cancel; duplicate ticket prevention | `kot.ts`; one KOT set per order round; idempotent rounds | IMPLEMENTED BUT UNVERIFIED | P0 | — | Re-run | done | `kot-lifecycle-timestamps`, `staff-mobile`, `pos-backend` | E-05 | VERIFIED COMPLETE | — |
| 04-04 | KDS transitions, crash recovery | KDS lifecycle table; polling; connection-lost banner; server restart ≤3/min (desktop) | IMPLEMENTED BUT UNVERIFIED | P1 | — | Re-run | done | `kitchen-board`, `logic` | E-05 | VERIFIED COMPLETE (jsdom) | on-screen review deferred |
| 04-05 | Menu availability / sold-out | `OutletMenuItem` offered / soldOut; server 422 | IMPLEMENTED BUT UNVERIFIED | P1 | — | Re-run | done | `outlet-menu`, `menu` | E-05 | VERIFIED COMPLETE | — |
| 04-06 | Discounts, complimentary items, manager approvals | discount policy; complimentary = 100 % line discount by a role whose limit allows it; in-place manager PIN approval for `order.discount` only | PARTIALLY IMPLEMENTED | P1 | 07-06 | Implemented for discounts | done | `staff-pin` S-08–S-10, `pin-lock` | E-12 | PARTIALLY VERIFIED (SQLite + jsdom). Headed enrolled approval not run. Refunds stay password (D-12). | B-09 |
| 04-07 | Post-acceptance modifications | qty on a sent item refused; added items → additional KOT; kitchen void → billing removal | IMPLEMENTED BUT UNVERIFIED | P1 | — | Re-run | done | `qr-transaction`, `pos-voided-item`, `kitchen-void*` | E-05 | VERIFIED COMPLETE | — |
| 04-08 | Receipt printing, cash drawer | `printing.ts`, ESC/POS, system driver, mock reports `simulated` | IMPLEMENTED BUT UNVERIFIED | P1 | — | Re-run unit; hardware BLOCKED | done | `bill-printing`, `phase7-units`, `integrations-p7` | E-05 | VERIFIED COMPLETE (software); hardware BLOCKED | B-03 |
| 04-09 | Shift handover, staff accountability | money desk, drawer, attendance; `actorId` on every audit row | IMPLEMENTED BUT UNVERIFIED | P1 | — | Re-run | done | `finance`, `staff` | E-03 | VERIFIED COMPLETE | — |
| 04-10 | Multi-user realistic workflows | Phase 12 day simulation, E2E suites (3-party QR) | IMPLEMENTED BUT UNVERIFIED | P1 | — | E2E not run here (resource rule) | — | `e2e/*` | DOC | IMPLEMENTED BUT UNVERIFIED | B-09 |

## WS05 — Offline-first and cloud sync

| ID | Requirement | Existing implementation | Initial | Sev | Deps | Planned change | Impl. | Tests | Evidence | Final | Blockers |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 05-01 | Offline order / KOT persistence | Desktop SQLite is the local truth; `SyncOperation` durable outbox | IMPLEMENTED BUT UNVERIFIED | P0 | — | Re-run | done | `tests/sync/desktop-sync` (38) | E-07 | VERIFIED COMPLETE | — |
| 05-02 | At-least-once delivery, exactly-once effects | `SyncOpReceipt(organizationId, opId)` unique: APPLIED / ALREADY / SUPERSEDED / CONFLICT | IMPLEMENTED BUT UNVERIFIED | P0 | — | Re-run | done | `desktop-sync`, `cloud-sync-api` | E-07 | VERIFIED COMPLETE | — |
| 05-03 | Retry, backoff, duplicate / out-of-order messages | `runner.ts`, `scheduler.ts`; cursor `<updatedAt>|<id>`; revision hash | IMPLEMENTED BUT UNVERIFIED | P0 | — | Re-run; adversarial #13 | done | `desktop-sync` | E-07 | VERIFIED COMPLETE | — |
| 05-04 | Conflict resolution by ownership | cloud authoritative for QR orders; desktop owns counter orders; `mirrorGuard` routes actions on mirrored orders to the cloud | IMPLEMENTED BUT UNVERIFIED | P0 | — | Re-run | done | `desktop-sync`, `mirror-guard*` | E-07 | VERIFIED COMPLETE | — |
| 05-05 | Version compatibility | migrator refuses newer-version migrations; wire types in `lib/sync/wire.ts` | IMPLEMENTED BUT UNVERIFIED | P1 | — | None | — | `tests/desktop/migrator` | E-10 | VERIFIED COMPLETE | — |
| 05-06 | Interrupted sync, network loss at checkout | durable outbox; POS "payment started but not confirmed" warning; lost response replays by key | IMPLEMENTED BUT UNVERIFIED | P0 | — | Re-run | done | `desktop-sync`, `payment-balance`, E2E PAYMENT-004a | E-07, E-03 | VERIFIED COMPLETE | — |
| 05-07 | Multiple terminals | LAN "terminal mode" is **Planned** (desktop-architecture §7) | MISSING | P1 | — | Not built (needs TLS on LAN, trustHostHeader) — documented | — | — | — | MISSING | D-08 |
| 05-08 | Device pairing & revocation | `DevicePairing`, `CloudDevice`, 90-day device tokens, revocable | IMPLEMENTED BUT UNVERIFIED | P1 | — | Re-run | done | `cloud-sync-api` | E-07 | VERIFIED COMPLETE | — |
| 05-09 | Sync queue diagnostics | Cloud Sync status screen, `dormant.ts` queue count | IMPLEMENTED BUT UNVERIFIED | P2 | — | None | — | `desktop-sync` | E-07 | VERIFIED COMPLETE | — |
| 05-10 | Long offline periods, lost updates, split-brain | ownership model avoids multi-master; split-brain not applicable to counter orders (one writer); QR orders decided only by the cloud | PARTIALLY IMPLEMENTED | P1 | — | Document the split-brain argument; no code | — | — | — | NOT APPLICABLE (by architecture, documented in `ARCHITECTURE_MAP.md`) | — |
| 05-11 | Deterministic failure injection (crash before/after durable write, lost ack, duplicate delivery, partition) | `desktop-sync` suite injects lost acks / duplicates / cloud errors | IMPLEMENTED BUT UNVERIFIED | P0 | — | Re-run | done | `desktop-sync` | E-07 | VERIFIED COMPLETE | — |

## WS06 — Security

| ID | Requirement | Existing implementation | Initial | Sev | Deps | Planned change | Impl. | Tests | Evidence | Final | Blockers |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 06-01 | Authentication, sessions (opaque hashed, idle, absolute, revocation) | `session.ts`, `login.ts` | IMPLEMENTED BUT UNVERIFIED | P0 | — | Re-run | done | `auth`, `session-security`, `auth-matrix` | E-02 | VERIFIED COMPLETE | — |
| 06-02 | RBAC, privilege escalation, rank ceilings | `rbac.ts`, `staff.ts` `assertCanGrant` | IMPLEMENTED BUT UNVERIFIED | P0 | — | Re-run | done | `auth-matrix` (10 roles × 15 endpoints), `staff` | E-02 | VERIFIED COMPLETE | — |
| 06-03 | Org / outlet isolation | `assertOutletInOrg`, `assertNamedOutletsInOrg`, scoped queries | IMPLEMENTED BUT UNVERIFIED | P0 | — | Re-run | done | `org-isolation`, `auth-matrix`, every domain suite | E-02 | VERIFIED COMPLETE | RLS not applied (06-19) |
| 06-04 | Endpoint authorization matrix | `auth-matrix.test.ts` covers 15 endpoints; no generated full-perimeter table | PARTIALLY IMPLEMENTED | P0 | — | This pass: automated perimeter test enumerating EVERY router table and asserting each non-public route is authenticated and each reauth route is declared (see `SECURITY_FINDINGS.md` §Perimeter) | done | `tests/api/route-perimeter.test.ts` (new) | E-11 | VERIFIED COMPLETE | — |
| 06-05 | Owner recovery, password reset | recovery codes, setup / reset links, verified email | IMPLEMENTED BUT UNVERIFIED | P0 | — | Re-run | done | `owner-recovery`, `password-lifecycle` | E-02 | VERIFIED COMPLETE | email delivery BLOCKED (B-04) |
| 06-06 | Idle locking, step-up auth | 15 min idle (server-side), `reauth.ts` scoped grants | IMPLEMENTED BUT UNVERIFIED | P0 | — | Re-run | done | `session-security`, `reauth-client` | E-02 | VERIFIED COMPLETE | — |
| 06-07 | Brute force & rate limiting | per email / IP; shared DB store option | IMPLEMENTED BUT UNVERIFIED | P0 | — | Re-run | done | `security`, `rate-limit-store` | E-02 | VERIFIED COMPLETE | — |
| 06-08 | CSRF | SameSite=Lax + Origin check on every state change | IMPLEMENTED BUT UNVERIFIED | P0 | — | Re-run | done | `security`, `routes` | E-02 | VERIFIED COMPLETE | — |
| 06-09 | XSS | React escaping; CSP `default-src 'self'` but `script-src 'unsafe-inline'` | PARTIALLY IMPLEMENTED | P1 | — | Nonce CSP not done (needs nonce middleware on every route) | — | `security-headers` | E-02 | PARTIALLY IMPLEMENTED | D-09 |
| 06-10 | SQL injection | Prisma parameterised; raw SQL only with bound params (`textContains`, date bounds) | IMPLEMENTED BUT UNVERIFIED | P0 | — | grep audit of `$queryRawUnsafe` / `$executeRawUnsafe` (this pass) | done | — | E-11 | VERIFIED COMPLETE (static) | — |
| 06-11 | SSRF | printer host guard; outbound adapters bounded | IMPLEMENTED BUT UNVERIFIED | P1 | — | Re-run | done | `phase7-units` SSRF guard, `integrations-routes` 422 | E-05 | VERIFIED COMPLETE | — |
| 06-12 | Electron IPC / preload isolation | sandbox, contextIsolation, allow-listed IPC, sender checks, fuses | IMPLEMENTED BUT UNVERIFIED | P0 | — | Re-run unit suite | done | `tests/desktop/shell-policy`, `desktop:verify` 42/42 (RC.5, not here) | E-10 | VERIFIED COMPLETE (unit); packaged verify NOT RUN here | B-09 |
| 06-13 | Local secrets / DB protection | DPAPI install secret; AES-GCM integration secrets; encrypted backups | IMPLEMENTED BUT UNVERIFIED | P1 | — | Re-run | done | `tests/desktop/*`, `integrations-p7` | E-10 | VERIFIED COMPLETE | — |
| 06-14 | Webhook authentication | HMAC raw body, tenant binding by provider account | IMPLEMENTED BUT UNVERIFIED | P0 | — | Re-run | done | `webhook-tenant` | E-07 | VERIFIED COMPLETE | — |
| 06-15 | Dependency vulnerabilities | `npm audit --omit=dev`; overrides `postcss@8.5.32`, `deepmerge-ts@8.0.2`; Zod 3 residual documented | IMPLEMENTED BUT UNVERIFIED | P1 | — | In-major PostCSS + deepmerge-ts overrides; no Next 16 / Zod 4 / Prisma 7 | done | — | E-01, E-01b | PARTIALLY IMPLEMENTED — 6→1 high (Zod 3; see R-10, `ZOD4_MIGRATION.md`) | Zod 4 needs owner approval |
| 06-16 | Supply chain | lockfile `npm ci`, secret scan, desktop payload scan | IMPLEMENTED BUT UNVERIFIED | P1 | — | None | — | `desktop/scripts/build.mjs` | DOC | IMPLEMENTED BUT UNVERIFIED | — |
| 06-17 | Customer-data privacy | PII masking in logs; `docs/data-retention.md`; no erasure workflow | PARTIALLY IMPLEMENTED | P2 | — | Erasure workflow not built (decision) | — | `infrastructure` | E-08 | PARTIALLY IMPLEMENTED | D-10 |
| 06-18 | Security regression tests | suites above | IMPLEMENTED BUT UNVERIFIED | P0 | — | Re-run | done | — | E-02 | VERIFIED COMPLETE | — |
| 06-19 | PostgreSQL RLS | design only (`docs/postgres-rls.md`) | PARTIALLY IMPLEMENTED | P1 | — | Not applied: production deployment decision; single-org deployments for now | — | — | — | BLOCKED (deployment decision) | B-05 |
| 06-20 | MFA | none | MISSING | P2 | — | Not built this pass (post-V1 per `security.md`) | — | — | — | MISSING | D-11 |

## WS07 — Shared-device staff PIN login

| ID | Requirement | Existing implementation | Initial | Sev | Deps | Planned change | Impl. | Tests | Evidence | Final | Blockers |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 07-01 | Individual staff PINs, never plaintext, proper hashing | none | MISSING | P3 | — | `StaffPin` table: bcrypt(cost 10) of `userId:pin` pepper-bound; 4–8 digits; weak PINs refused | **done** | `tests/auth/staff-pin.test.ts` | E-12 | VERIFIED COMPLETE (SQLite) | PG run deferred (B-07) |
| 07-02 | Fast switching on a shared terminal (Owner / Manager / Cashier profiles) | none | MISSING | P3 | 07-01 | `POST /api/auth/pin/switch`: terminal-bound; ends the previous session, starts a new one for the PIN's user; profiles listed per terminal | done | same | E-12 | VERIFIED COMPLETE | UI: lock screen component + POS header button (07-15) |
| 07-03 | Terminal locking & idle timeout | 15-min server idle exists; no explicit "lock" | PARTIALLY IMPLEMENTED | P3 | 07-01 | `POST /api/auth/pin/lock`: revokes the session, keeps the terminal enrolled; lock screen shows staff list | done | same | E-12 | VERIFIED COMPLETE | — |
| 07-04 | Session invalidation on switch | `revokeToken` | IMPLEMENTED | P3 | — | switch revokes the previous cookie's session in the same request | done | same | E-12 | VERIFIED COMPLETE | — |
| 07-05 | Offline authentication | desktop = local server + local DB: PIN verification is local by construction | IMPLEMENTED (by architecture) | P3 | — | Document; no network call in the PIN path | done | — | source review | PARTIALLY VERIFIED (by construction). No offline-network trace was captured. | — |
| 07-06 | Manager approval in place (discount above limit etc.) | none | MISSING | P3 | 07-01 | `POST /api/auth/pin/approve` + `discountGuardTx` consumes `order.discount` in the acting tx | **done** for discounts (server S-08/S-09/S-10 + jsdom DiscountDialog) | `staff-pin`, `pin-lock` | E-12 | VERIFIED COMPLETE (discount only; refunds/voids stay password — D-12) | — |
| 07-07 | Owner step-up stays password-based | `reauth.ts` | IMPLEMENTED | P3 | — | PIN never satisfies a `reauth` scope (refunds, voids, settings) | done | same | E-12 | VERIFIED COMPLETE | — |
| 07-08 | PIN reset & revocation | none | MISSING | P3 | 07-01 | self-set with password; manager / owner reset for lower rank (reauth `staff.manage`); revoke on deactivation / role revoke | done | same | E-12 | VERIFIED COMPLETE | — |
| 07-09 | Brute-force protection | rate limiter exists | PARTIALLY IMPLEMENTED | P3 | — | per-user attempt counter in the DB (5 → 15-min lock, 10 → disabled until reset) + per-terminal rate limit | done | same | E-12 | VERIFIED on SQLite unit S-06 only. Manual E-21 rejected one wrong PIN. Lockout thresholds were not exercised in the browser. | — |
| 07-10 | Permission changes while offline | ctx rebuilt from the DB per request (local DB on desktop) | IMPLEMENTED | P3 | — | Document: on the desktop the DB *is* local, so revocation is immediate | — | `auth-matrix` role removed mid-session | E-02 | VERIFIED COMPLETE | — |
| 07-11 | Employee-level audit trail | `actorId` everywhere; new audit actions `PIN_SET / PIN_LOGIN / PIN_FAILED / PIN_LOCKED / PIN_RESET / PIN_APPROVAL` | MISSING | P3 | 07-01 | added | done | same | E-12 | VERIFIED COMPLETE | — |
| 07-12 | Device enrollment | none for the PIN path (cloud `DevicePairing` is for sync) | MISSING | P3 | — | `Terminal` table: enrolled by an Owner/Manager with password step-up (`settings.manage`); cookie-bound terminal token (SHA-256 at rest); PIN login only from an enrolled terminal | done | same | E-12 | VERIFIED COMPLETE | — |
| 07-13 | Lost-device recovery | — | MISSING | P3 | 07-12 | revoke terminal → every PIN session on it ends; procedure in `docs/staff-pin-login.md` | done | same | E-12, E-21 | PARTIALLY VERIFIED. Unit S-11 covers session end. Manual E-21 saw only this browser: after revoking Test Till 1, `/lock` offered password sign-in. Another browser's live session was not checked. | — |
| 07-14 | Preserve active orders during switching | orders are server rows, not session state | IMPLEMENTED (by architecture) | P3 | — | test: order opened by A survives switch to B and is visible to B with permission | done | same | E-12, E-21 | VERIFIED for the manual switch the user performed (order kept) and for unit S-14. | — |
| 07-15 | UI: lock screen / switch user / PIN pad | none | MISSING | P3 | 07-02 | `src/features/pos/components/PinLockScreen.tsx` + `/lock` page + terminal settings card | done (jsdom) | `tests/ui/pin-lock.test.tsx` | E-12, E-14, E-16, E-21 | PARTIALLY VERIFIED. jsdom plus user-performed E-21 (enroll, wrong PIN, correct PIN, switch, disabled staff, revoked till). Lockout and a locked protected-route check were not done in the browser. | — |
| 07-16 | Migration (both engines) | — | MISSING | P3 | — | `20261102100000_staff_pin_terminals` SQLite + PG; drift check | done | `migrate diff` | E-06b | PARTIALLY VERIFIED. SQLite drift empty (E-06b). PG file generated, not applied. | B-07 |

## WS08 — Database architecture

| ID | Requirement | Existing implementation | Initial | Sev | Deps | Planned change | Impl. | Tests | Evidence | Final | Blockers |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 08-01 | SQLite / PostgreSQL compatibility | one schema, `pg-schema.mjs` emits PG variant; committed PG history | IMPLEMENTED BUT UNVERIFIED | P0 | — | SQLite drift check here; PG deferred | done | `migrate diff` | E-06 | VERIFIED COMPLETE (SQLite); PG BLOCKED locally | B-07 |
| 08-02 | Decimal precision | `DECIMAL_CLASSES`, every Decimal field classified or generation fails | IMPLEMENTED BUT UNVERIFIED | P0 | — | Re-run | done | `decimal-precision` | E-06 | VERIFIED COMPLETE | — |
| 08-03 | FKs, unique constraints | schema; `PRAGMA foreign_key_check` in the desktop migrator | IMPLEMENTED BUT UNVERIFIED | P0 | — | Re-run | done | `invariants`, `migrator` | E-06, E-10 | VERIFIED COMPLETE | — |
| 08-04 | Transaction isolation | SERIALIZABLE + retry | IMPLEMENTED BUT UNVERIFIED | P0 | — | see 01-01 | — | — | E-03 | VERIFIED COMPLETE | — |
| 08-05 | Schema evolution / migration history | 38 migrations, additive; migrator refuses edited / newer | IMPLEMENTED BUT UNVERIFIED | P0 | — | Re-run | done | `migrator`, `upgrade-restore` | E-10 | VERIFIED COMPLETE | — |
| 08-06 | Tenant-scoped access / RLS feasibility | app-layer; RLS design | PARTIALLY IMPLEMENTED | P1 | — | see 06-19 | — | — | — | BLOCKED | B-05 |
| 08-07 | Indexes, query plans, N+1 | indexes on hot paths; `docs/performance-and-load-test.md` | IMPLEMENTED BUT UNVERIFIED | P2 | — | Index review of the new tables only (this pass) | done | — | — | IMPLEMENTED BUT UNVERIFIED | B-08 |
| 08-08 | Pooling, pagination | cursor paging, `take ≤ 200`, row caps | IMPLEMENTED BUT UNVERIFIED | P2 | — | None | — | `reports`, `admin-queries` | E-08 | VERIFIED COMPLETE | — |
| 08-09 | Archival, retention, orphaned records | `docs/data-retention.md`, export retention, session purge | PARTIALLY IMPLEMENTED | P2 | — | None this pass | — | `export-lifecycle` retention | E-08 | PARTIALLY IMPLEMENTED | D-10 |
| 08-10 | Backup consistency / restore verification | `backup-drill.mjs`, desktop verified backups | IMPLEMENTED BUT UNVERIFIED | P0 | — | Re-run desktop backup suites | done | `backup`, `upgrade-restore`, `durable` | E-10 | VERIFIED COMPLETE (disposable DBs) | production drill BLOCKED (B-02) |

## WS09 — Performance and scalability

| ID | Requirement | Existing implementation | Initial | Sev | Deps | Planned change | Impl. | Tests | Evidence | Final | Blockers |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 09-01 | Baselines recorded before optimisation | `docs/performance-and-load-test.md`, `desktop-architecture.md` §14, `tests/perf/*` | IMPLEMENTED BUT UNVERIFIED | P2 | — | Record this machine's baseline for the auth + order hot path (`PERFORMANCE_BASELINES.md`) | statement budget only | `tests/perf/guest-order-statements.test.ts` | E-13a | PARTIALLY VERIFIED. Statement counts passed (2). Latency, load, and production-build measurements were not run. Older lab numbers are not evidence for these changes. | approval required before load or production-build measurement |
| 09-02 | POS checkout / order / KOT latency | measured 115–328 ms (prod) | IMPLEMENTED BUT UNVERIFIED | P2 | — | None | — | — | DOC | IMPLEMENTED BUT UNVERIFIED | B-08 |
| 09-03 | Desktop startup / memory | measured Phase 7 | IMPLEMENTED BUT UNVERIFIED | P2 | — | None (no Electron build here) | — | — | DOC | IMPLEMENTED BUT UNVERIFIED | B-09 |
| 09-04 | N+1 / indexes | kitchen poll lock fix; indexes | IMPLEMENTED BUT UNVERIFIED | P2 | — | PIN tables indexed on their lookups | done | — | — | IMPLEMENTED BUT UNVERIFIED | — |
| 09-05 | Large menus / inventories, reports | row caps, pagination; menu endpoint ≤ 1000 items in one response (known) | PARTIALLY IMPLEMENTED | P2 | — | None | — | — | DOC | PARTIALLY IMPLEMENTED | D-13 |
| 09-06 | Concurrent cashiers / high volume / multi-restaurant | load test 25 clients 0 errors (lab) | IMPLEMENTED BUT UNVERIFIED | P2 | — | None | — | `load-test.mjs` | DOC | IMPLEMENTED BUT UNVERIFIED | B-08 |

## WS10 — Reliability and disaster recovery

| ID | Requirement | Existing implementation | Initial | Sev | Deps | Planned change | Impl. | Tests | Evidence | Final | Blockers |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 10-01 | Backup scheduling, integrity, encryption | desktop: launch / 12 h / pre-migration; `VACUUM INTO` + integrity + SHA-256; hosted: AES-GCM drill | IMPLEMENTED BUT UNVERIFIED | P0 | — | Re-run | done | `backup-schedule`, `backup` | E-10 | VERIFIED COMPLETE | prod drill B-02 |
| 10-02 | Corruption detection | integrity check on backup; `db-verify.mjs` | IMPLEMENTED BUT UNVERIFIED | P0 | — | Re-run | done | `backup` corrupt file refused | E-10 | VERIFIED COMPLETE | — |
| 10-03 | Power-loss / crash recovery | WAL; `durable.ts` fsync-before-rename | IMPLEMENTED BUT UNVERIFIED | P0 | — | Re-run | done | `durable` | E-10 | VERIFIED COMPLETE (call order); physical power-cut drill BLOCKED | B-03 |
| 10-04 | Interrupted install / migration | one tx per migration; rollback; pre-migration backup; upgrade from previous release | IMPLEMENTED BUT UNVERIFIED | P0 | — | Re-run | done | `upgrade-restore`, `migrator` | E-10 | VERIFIED COMPLETE | — |
| 10-05 | Network / cloud outage | offline-first; sync outbox; banners | IMPLEMENTED BUT UNVERIFIED | P1 | — | see WS05 | — | — | E-07 | VERIFIED COMPLETE | — |
| 10-06 | Peripheral failure (printer after settlement) | print job failure never undoes a payment; `PrintJob` status; reprint | IMPLEMENTED BUT UNVERIFIED | P1 | — | adversarial #18 | done | `bill-printing`, `integrations-p7` | E-05 | VERIFIED COMPLETE | — |
| 10-07 | Disk full / low memory | no orphan backup on full disk (Batch 2) | IMPLEMENTED BUT UNVERIFIED | P1 | — | Re-run | done | `backup` disk-full | E-10 | VERIFIED COMPLETE | — |
| 10-08 | Clock skew, time zones | business-day util per outlet TZ; clock-source fixes; sessions use server time only | PARTIALLY IMPLEMENTED | P1 | — | adversarial #17: new test that a backwards-stepping clock cannot revive an expired session or make a payment "future" (this pass) | done | `tests/auth/clock-skew.test.ts` (new) | E-11 | VERIFIED COMPLETE | — |
| 10-09 | Recovery drills, emergency procedures | `docs/production-hardening/rollback-runbook.md`, `backup-and-recovery-procedure.md`, `incident-response.md` | IMPLEMENTED | P1 | — | None | — | — | DOC | IMPLEMENTED BUT UNVERIFIED (procedures exist; prod drill not run) | B-02 |

## WS11 — Windows desktop and release engineering

| ID | Requirement | Existing implementation | Initial | Sev | Deps | Planned change | Impl. | Tests | Evidence | Final | Blockers |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 11-01 | Electron packaging, installer, fresh install, upgrade, data preservation | `desktop/`, electron-builder, `verify-package.ts`; RC.5 run 42/42 (Prashanth, 2026-10-28) | IMPLEMENTED BUT UNVERIFIED | P1 | — | **Not touched** (RC.5 boundary). Unit suites re-run only | done | `tests/desktop/*` | E-10 | IMPLEMENTED BUT UNVERIFIED (packaging not run here) | B-06, B-09 |
| 11-02 | Code signing | none | BLOCKED | P1 | — | — | — | — | — | BLOCKED | B-06 |
| 11-03 | Secure update architecture, rollback | designed (Planned §9); downgrade protection implemented | PARTIALLY IMPLEMENTED | P1 | — | None this pass | — | `migrator` | E-10 | PARTIALLY IMPLEMENTED | D-14 |
| 11-04 | Diagnostic logging | `main.log`, `server.log`, structured | IMPLEMENTED BUT UNVERIFIED | P2 | — | None | — | — | DOC | IMPLEMENTED BUT UNVERIFIED | — |
| 11-05 | Printer / cash drawer / hardware | software done; hardware untested | BLOCKED | P1 | — | — | — | — | — | BLOCKED | B-03 |
| 11-06 | Offline licensing design | none | MISSING | P3 | — | Design note only (`ARCHITECTURE_MAP.md` §Licensing); no code | — | — | — | MISSING (design noted) | D-15 |
| 11-07 | Reproducible builds / release automation | CI builds on 3 OSes; version pin | IMPLEMENTED BUT UNVERIFIED | P2 | — | None | — | — | DOC | IMPLEMENTED BUT UNVERIFIED | — |

## WS12 — Testing and quality

| ID | Requirement | Existing implementation | Initial | Sev | Deps | Planned change | Impl. | Tests | Evidence | Final | Blockers |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 12-01 | Unit / integration / E2E | 242 vitest files (2,920 tests), 141 browser specs, 12 desktop | IMPLEMENTED BUT UNVERIFIED | P1 | — | Targeted re-runs here; full suites recorded by RC.5 2026-10-28 | partial | — | E-01…E-13 | IMPLEMENTED BUT UNVERIFIED (full run not repeated here) | B-09 |
| 12-02 | Property-based | none | MISSING | P2 | — | see 01-09 | — | — | — | MISSING | D-04 |
| 12-03 | State-machine, concurrency, failure-injection, migration tests | exist (WS01, WS05, WS08) | IMPLEMENTED BUT UNVERIFIED | P1 | — | Re-run | done | — | E-03…E-10 | VERIFIED COMPLETE | — |
| 12-04 | Desktop / cloud contract tests | `cloud-sync-api`, `desktop-sync`, wire types | IMPLEMENTED BUT UNVERIFIED | P1 | — | Re-run | done | — | E-07 | VERIFIED COMPLETE | — |
| 12-05 | API negative testing | `tests/api/*` 401/403/404/409/413/422 | IMPLEMENTED BUT UNVERIFIED | P1 | — | Re-run | done | — | E-06 | VERIFIED COMPLETE | — |
| 12-06 | Flaky-test detection | none automated; RC.5 classified F1–F10 by hand | PARTIALLY IMPLEMENTED | P2 | — | None (CI retry policy is a CI decision) | — | — | — | PARTIALLY IMPLEMENTED | D-16 |
| 12-07 | CI gates | `.github/workflows/ci.yml` | IMPLEMENTED | P1 | — | None | — | — | DOC | IMPLEMENTED BUT UNVERIFIED | — |
| 12-08 | Adversarial cross-system scenarios (Part 4) | see §Adversarial below | mixed | P0 | — | Map + add | done | — | — | see rows A-01…A-20 | — |

## WS13 — Observability

| ID | Requirement | Existing implementation | Initial | Sev | Deps | Planned change | Impl. | Tests | Evidence | Final | Blockers |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 13-01 | Structured logging, request correlation | `observability/log.ts` JSON + request id; `x-request-id` honoured | IMPLEMENTED BUT UNVERIFIED | P2 | — | Re-run | done | `infrastructure` | E-08 | VERIFIED COMPLETE | — |
| 13-02 | Distributed tracing | none (request id only; no OTel) | MISSING | P3 | — | Not added (single-process desktop; dependency rule) | — | — | — | MISSING | D-17 |
| 13-03 | Error monitoring, 5xx alerts | `alerts.ts`, `metrics.ts`, `/api/system/metrics` bearer | IMPLEMENTED BUT UNVERIFIED | P2 | — | Re-run | done | `infrastructure` | E-08 | VERIFIED COMPLETE | — |
| 13-04 | Payment reconciliation / sync failure alerts | anomalies + notifications; Cloud Sync status | IMPLEMENTED BUT UNVERIFIED | P2 | — | Re-run | done | `anomaly`, `desktop-sync` | E-07 | VERIFIED COMPLETE | — |
| 13-05 | DB health, latency metrics | `/api/health`, timing headers, slow-request log | IMPLEMENTED BUT UNVERIFIED | P2 | — | Re-run | done | `infra` | E-08 | VERIFIED COMPLETE | — |
| 13-06 | Support diagnostic bundle | desktop log folder; no one-click bundle | PARTIALLY IMPLEMENTED | P2 | — | Not built this pass | — | — | — | PARTIALLY IMPLEMENTED | D-18 |
| 13-07 | Redaction | credential keys, free-text secrets, PII masks | IMPLEMENTED BUT UNVERIFIED | P1 | — | Re-run | done | `infrastructure` | E-08 | VERIFIED COMPLETE | — |
| 13-08 | Runbooks | `production-runbook.md`, `incident-response.md`, `rollback-runbook.md` | IMPLEMENTED | P2 | — | None | — | — | DOC | IMPLEMENTED | — |

## WS14 — User experience

| ID | Requirement | Existing implementation | Initial | Sev | Deps | Planned change | Impl. | Tests | Evidence | Final | Blockers |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 14-01 | POS efficiency, cashier usability, keyboard shortcuts (`/` search), touch ≥ 40 px | `src/features/pos` | IMPLEMENTED BUT UNVERIFIED | P2 | — | None beyond WS07 lock screen | — | `components`, `logic` | DOC | IMPLEMENTED BUT UNVERIFIED | on-screen review B-09 |
| 14-02 | Kitchen interface (just-in, connection lost) | Batch F | IMPLEMENTED BUT UNVERIFIED | P2 | — | Re-run | done | `kitchen-board` | E-05 | VERIFIED COMPLETE (jsdom) | — |
| 14-03 | Owner dashboards, approvals on phone | `/manager`, `/captain` | IMPLEMENTED BUT UNVERIFIED | P2 | — | None | — | `mobile` | DOC | IMPLEMENTED BUT UNVERIFIED | — |
| 14-04 | Accessibility, responsive | axe sweep in `quality-sweep.spec.ts` (CI) | IMPLEMENTED BUT UNVERIFIED | P2 | — | None (E2E not run here) | — | — | DOC | IMPLEMENTED BUT UNVERIFIED | B-09 |
| 14-05 | Loading / error / offline states | banners, stale-data, connection lost | IMPLEMENTED BUT UNVERIFIED | P2 | — | None | — | — | E-05 | VERIFIED COMPLETE (jsdom) | — |
| 14-06 | Undo / confirmation | `ActionButton` confirm / required note; reauth dialog | IMPLEMENTED | P2 | — | None | — | `reauth-dialog` | DOC | IMPLEMENTED BUT UNVERIFIED | — |
| 14-07 | Onboarding, staff guidance | first-run wizard; `docs/handover/staff-guides`; starter menu | IMPLEMENTED | P2 | — | PIN login operating procedure added (`docs/staff-pin-login.md`) | done | — | — | IMPLEMENTED | — |

## WS15 — Premium features (₹50,000 tier)

| ID | Requirement | Existing implementation | Initial | Sev | Deps | Planned change | Impl. | Tests | Evidence | Final | Blockers |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 15-01 | Daily closing, cash reconciliation | money desk, day lock, closing blockers | IMPLEMENTED BUT UNVERIFIED | P2 | — | Re-run | done | `finance*`, `money-desk*` | E-03 | VERIFIED COMPLETE | — |
| 15-02 | Cashier profitability | none as a report (sales by cashier exist via `actorId`) | PARTIALLY IMPLEMENTED | P3 | — | Not built (gap matrix) | — | — | — | PARTIALLY IMPLEMENTED | D-19 |
| 15-03 | Outlet profitability, department P&L | `departmentCosting.ts`, P&L estimate | IMPLEMENTED BUT UNVERIFIED | P3 | — | Re-run | done | `analytics-p5`, `department*` | E-08 | VERIFIED COMPLETE (labelled estimate) | — |
| 15-04 | Dish contribution margins, menu engineering | `menuEngineering.ts` | IMPLEMENTED BUT UNVERIFIED | P3 | — | Re-run | done | `menu-engineering*` | E-08 | VERIFIED COMPLETE | — |
| 15-05 | Actual vs theoretical food cost | `variance.ts`, worksheet | IMPLEMENTED BUT UNVERIFIED | P3 | — | Re-run | done | `production-worksheet*`, `variance*` | E-04 | VERIFIED COMPLETE | — |
| 15-06 | Ingredient price intelligence, wastage analytics | `supplierPrices.ts`, `inventoryInsights.ts` | IMPLEMENTED BUT UNVERIFIED | P3 | — | Re-run | done | `inventory-insights*` | E-04 | VERIFIED COMPLETE | — |
| 15-07 | Procurement optimisation, smart replenishment | `reorder.ts`, `rfq.ts`, `replenishmentAlerts.ts` | IMPLEMENTED BUT UNVERIFIED | P3 | — | Re-run | done | `reorder`, `rfq` | E-04 | VERIFIED COMPLETE | — |
| 15-08 | Owner mobile dashboard, remote approvals, notifications | `/manager` phone screens, approvals, notifications | IMPLEMENTED BUT UNVERIFIED | P3 | — | None | — | `mobile`, `staff-mobile` | DOC | IMPLEMENTED BUT UNVERIFIED | — |
| 15-09 | CRM, loyalty, segmentation | `crm.ts`, `loyalty.ts`, `loyaltyTiers.ts`, segments | IMPLEMENTED BUT UNVERIFIED | P3 | — | Re-run | done | `crm-loyalty` | E-08 | VERIFIED COMPLETE | messaging delivery BLOCKED (B-04) |
| 15-10 | Multi-outlet reporting, central procurement | outlet comparison analytics; procurement is per outlet | PARTIALLY IMPLEMENTED | P3 | — | see WS17 | — | `analytics-p5` outlet comparison | E-08 | PARTIALLY IMPLEMENTED | WS17 |
| 15-11 | AI-assisted insights, demand forecasting | deterministic `insights.ts`; reorder forecast with censoring | IMPLEMENTED BUT UNVERIFIED | P3 | — | see WS18 | — | `analytics-p5` insights, `reorder` | E-08 | VERIFIED COMPLETE (deterministic) | — |
| 15-12 | Data-quality / completeness indicators | unpriced materials flagged; estimated recipes never costed; P&L labelled estimate | IMPLEMENTED BUT UNVERIFIED | P3 | — | Re-run | done | `coders-cafe-recipes`, `recipes` | E-04 | VERIFIED COMPLETE | — |

## WS16 — External integrations

| ID | Requirement | Existing implementation | Initial | Sev | Deps | Planned change | Impl. | Tests | Evidence | Final | Blockers |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 16-01 | SBI UPI | adapter stub fails closed; emulator; spec needed | BLOCKED | P0 | — | — | — | `upi-direct-bank` | E-03 | BLOCKED | B-01 |
| 16-02 | Payment providers (Razorpay legacy) | adapter, legacy-only | IMPLEMENTED BUT UNVERIFIED | P1 | — | Re-run | done | `razorpay` | E-03 | VERIFIED COMPLETE (no network) | live keys B-01 |
| 16-03 | Settlement reconciliation | mock feed | see 02-16 | P1 | — | — | — | — | E-03 | BLOCKED (live) | B-01 |
| 16-04 | Tally / Zoho | `accountingSync.ts`, CSV / Tally format | IMPLEMENTED BUT UNVERIFIED | P3 | — | Re-run | done | `phase7-units`, `integrations-p7` | E-05 | VERIFIED COMPLETE (format only); live BLOCKED | B-04 |
| 16-05 | Aggregators | mock adapter, finance recon | IMPLEMENTED BUT UNVERIFIED | P3 | — | — | — | `integrations-p7` | E-05 | BLOCKED (partner APIs) | B-04 |
| 16-06 | SMS / Email / WhatsApp | outbox, Twilio contract, Resend | IMPLEMENTED BUT UNVERIFIED | P3 | — | Re-run | done | `integrations-p7`, `password-reset-email` | E-05 | VERIFIED COMPLETE (mock); live BLOCKED | B-04 |
| 16-07 | Printers / drawers | see 04-08 | — | P1 | — | — | — | — | E-05 | hardware BLOCKED | B-03 |
| 16-08 | Webhook providers, credential isolation, diagnostics | HMAC, AES-GCM secrets, write-only secrets in API | IMPLEMENTED BUT UNVERIFIED | P1 | — | Re-run | done | `webhook-tenant`, `integrations-routes` | E-07 | VERIFIED COMPLETE | — |

## WS17 — Multi-outlet and SaaS

| ID | Requirement | Existing implementation | Initial | Sev | Deps | Planned change | Impl. | Tests | Evidence | Final | Blockers |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 17-01 | Multi-restaurant tenancy (organizations), multi-outlet permissions | `Organization`, `Outlet`, `Membership(outletId?)`, org-wide roles | IMPLEMENTED BUT UNVERIFIED | P1 | — | Re-run | done | `auth-matrix`, `org-isolation` | E-02 | VERIFIED COMPLETE (app-layer) | RLS B-05 |
| 17-02 | Central menu, outlet pricing / availability | `OutletMenuItem` | IMPLEMENTED BUT UNVERIFIED | P2 | — | Re-run | done | `outlet-menu` | E-05 | VERIFIED COMPLETE | — |
| 17-03 | Outlet stock, outlet staff, inter-outlet transfers | per-outlet ledger; transfers | IMPLEMENTED BUT UNVERIFIED | P2 | — | Re-run | done | `workflows` | E-04 | VERIFIED COMPLETE | — |
| 17-04 | Consolidated reporting | outlet comparison; timezone per outlet | IMPLEMENTED BUT UNVERIFIED | P2 | — | Re-run | done | `timezone`, `analytics-p5` | E-08 | VERIFIED COMPLETE | — |
| 17-05 | Central procurement | none (per outlet) | MISSING | P3 | — | Not built (design in `ARCHITECTURE_MAP.md`) | — | — | — | MISSING | D-20 |
| 17-06 | Subscriptions, entitlements, renewals, metering, offboarding | none | MISSING | P3 | — | Design only this pass (`ARCHITECTURE_MAP.md` §SaaS); feature flags exist (`lib/edition.ts`) | — | — | — | MISSING | D-21 |
| 17-07 | Tenant onboarding | bootstrap owner, first run, bulk import | PARTIALLY IMPLEMENTED | P3 | — | None | — | `bootstrap`, `bulk-import*` | E-02 | PARTIALLY IMPLEMENTED | — |
| 17-08 | Backward-compatible migrations, feature flags | all migrations additive; `Feature` flags | IMPLEMENTED | P1 | — | PIN migration additive | done | `migrate diff` | E-12 | VERIFIED COMPLETE | — |

## WS18 — AI and advanced analytics

| ID | Requirement | Existing implementation | Initial | Sev | Deps | Planned change | Impl. | Tests | Evidence | Final | Blockers |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 18-01 | Natural-language analytics | none | MISSING | P4 | — | Not built (no LLM dependency / credentials; safety design in `ARCHITECTURE_MAP.md` §AI) | — | — | — | MISSING | D-22 |
| 18-02 | Explainable cost insights, deterministic facts | `insights.ts` explanations | IMPLEMENTED BUT UNVERIFIED | P4 | — | Re-run | done | `analytics-p5` | E-08 | VERIFIED COMPLETE | — |
| 18-03 | Demand forecasting / consumption prediction | reorder forecast (censored history handled) | IMPLEMENTED BUT UNVERIFIED | P4 | — | Re-run | done | `reorder` | E-04 | VERIFIED COMPLETE (statistical, labelled) | — |
| 18-04 | Inventory anomaly / suspicious activity detection | `anomaly.ts` rules | IMPLEMENTED BUT UNVERIFIED | P4 | — | Re-run | done | `anomaly` | E-08 | VERIFIED COMPLETE | — |
| 18-05 | Menu pricing recommendations | menu engineering quadrant | IMPLEMENTED BUT UNVERIFIED | P4 | — | — | — | — | E-08 | VERIFIED COMPLETE | — |
| 18-06 | Human approval for consequential actions; AI never alters money / stock | no AI write path exists (by construction) | VERIFIED (by construction) | P4 | — | Document invariant | done | — | — | VERIFIED COMPLETE | — |
| 18-07 | Hallucination evaluation, tenant privacy | N/A until an LLM path exists | NOT APPLICABLE | P4 | — | — | — | — | — | NOT APPLICABLE | D-22 |

## WS19 — Architecture and maintainability

| ID | Requirement | Existing implementation | Initial | Sev | Deps | Planned change | Impl. | Tests | Evidence | Final | Blockers |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 19-01 | Module boundaries, dependency direction | UI → API → services → domain/db; edition boundary test | IMPLEMENTED BUT UNVERIFIED | P2 | — | Re-run | done | `edition-boundary`, `route-gating` | E-02 | VERIFIED COMPLETE | — |
| 19-02 | Duplicate logic, circular deps | none found in the auth path reviewed; no tooling (madge) | PARTIALLY IMPLEMENTED | P3 | — | None | — | — | — | PARTIALLY IMPLEMENTED | D-23 |
| 19-03 | Large services | `reports.ts` 937, `analytics.ts` 899, `orders.ts` 876 lines | PARTIALLY IMPLEMENTED | P3 | — | No speculative rewrite | — | — | — | PARTIALLY IMPLEMENTED (documented) | — |
| 19-04 | API consistency, error conventions | `respond.ts`, router | IMPLEMENTED | P2 | — | PIN routes follow it | done | `route-perimeter` | E-11 | VERIFIED COMPLETE | — |
| 19-05 | Type safety, validation | strict TS, Zod | IMPLEMENTED | P1 | — | `tsc` here | done | — | E-01 | VERIFIED COMPLETE | — |
| 19-06 | Background jobs, events | in-process worker, `afterCommit.ts`, outbox | IMPLEMENTED BUT UNVERIFIED | P2 | — | Re-run | done | `desktop-edition-background` | E-07 | VERIFIED COMPLETE | — |
| 19-07 | Dependency upgrades | Next 15.5.28, Prisma 6.19 | IMPLEMENTED | P2 | — | audit only | done | — | E-01 | VERIFIED | — |
| 19-08 | Architecture docs, tech debt | `ARCHITECTURE.md` (stale header), this folder | PARTIALLY IMPLEMENTED | P2 | — | `ARCHITECTURE_MAP.md` written | done | — | — | VERIFIED COMPLETE | — |

## WS20 — Commercial readiness

| ID | Requirement | Existing implementation | Initial | Sev | Deps | Planned change | Impl. | Tests | Evidence | Final | Blockers |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 20-01 | Onboarding, menu / recipe / inventory imports | `bulkImport.ts` CSV, starter menu, Coders' Cafe seed | IMPLEMENTED BUT UNVERIFIED | P3 | — | Re-run | done | `bulk-import*` | E-08 | VERIFIED COMPLETE | — |
| 20-02 | Staff provisioning | invitations, setup links, PIN (new) | IMPLEMENTED | P3 | — | — | done | `staff-invite*`, `staff-pin` | E-12 | VERIFIED COMPLETE | — |
| 20-03 | POS migration tools | Petpooja gap matrix; mapping queue; CSV | PARTIALLY IMPLEMENTED | P3 | — | None | — | — | DOC | PARTIALLY IMPLEMENTED | — |
| 20-04 | Training, support escalation, pilot acceptance | `docs/handover/*`, acceptance checklists | IMPLEMENTED | P3 | — | None | — | — | DOC | IMPLEMENTED (documents) | real acceptance BLOCKED B-03 |
| 20-05 | Subscription / renewal workflows | none | MISSING | P3 | — | see 17-06 | — | — | — | MISSING | D-21 |
| 20-06 | Product analytics, feedback | feedback loop (CRM); no product telemetry | PARTIALLY IMPLEMENTED | P4 | — | None (privacy decision) | — | — | — | PARTIALLY IMPLEMENTED | D-24 |
| 20-07 | Data export, offboarding | report CSV exports, background export jobs; no whole-tenant export | PARTIALLY IMPLEMENTED | P3 | — | None | — | `export-lifecycle` | E-08 | PARTIALLY IMPLEMENTED | D-10 |
| 20-08 | ROI reporting | none | MISSING | P4 | — | None | — | — | — | MISSING | — |

## Adversarial cross-system scenarios (Part 4)

| ID | Scenario | Expected behaviour | Existing test | Status | Evidence |
|---|---|---|---|---|---|
| A-01 | Two cashiers settle the same order at once | exactly one SUCCESS up to the balance; the other refused or capped | `payment-balance` concurrent creations / verifications | VERIFIED COMPLETE | E-03 |
| A-02 | Payment succeeds while the desktop crashes | payment row is durable (WAL); UI warns "started but not confirmed"; recovery worker resolves pending | `payment-recovery`, E2E PAYMENT-004a | VERIFIED COMPLETE (service) | E-03 |
| A-03 | Refund retried after a timeout | same idempotency key → original outcome; gateway UNKNOWN → settle by hand | `payment-hardening`, `gateway-refunds` | VERIFIED COMPLETE | E-03 |
| A-04 | QR order arrives twice | Idempotency-Key required; replay returns the original | `qr-transaction`, `guest-routes` | VERIFIED COMPLETE | E-05 |
| A-05 | KOT accepted offline, sync restarts | `SyncOperation` outbox replayed; receipt ALREADY | `desktop-sync` | VERIFIED COMPLETE | E-07 |
| A-06 | Cashier switches accounts with an order open | order is a server row; new staff sees it per permission; previous session revoked | `staff-pin` (new, S-14) | VERIFIED COMPLETE | E-12 |
| A-07 | Manager's permissions revoked while offline | desktop DB is local → next request rebuilds ctx → 403; PIN approval from a revoked manager refused | `auth-matrix` role removed; `staff-pin` revoked approver | VERIFIED COMPLETE | E-02, E-12 |
| A-08 | Internet lost during a busy shift | counter flow needs no network; QR path cloud-only | `desktop-sync`, architecture | VERIFIED COMPLETE (by construction + suite) | E-07 |
| A-09 | DB locked during stock deduction | busy timeout 5 s + queued writes; 503 Retry-After on SQLITE_BUSY | `security`/`routes` 503 mapping; load test | IMPLEMENTED BUT UNVERIFIED | DOC |
| A-10 | Supplier delivery posted twice | GRN idempotency key; concurrent posting → one ledger set | `inventory-procurement` | VERIFIED COMPLETE | E-04 |
| A-11 | Stock count overlaps active sales | count is frozen at freeze time; variance computed against the frozen snapshot | `workflows` count freeze | VERIFIED COMPLETE | E-04 |
| A-12 | Upgrade fails mid-migration | one tx per migration; pre-migration backup; app refuses to start with pointer to backup | `upgrade-restore`, `migrator` | VERIFIED COMPLETE | E-10 |
| A-13 | Cloud relay delivers events out of order | cursor + revision hash; SUPERSEDED outcome | `desktop-sync` | VERIFIED COMPLETE | E-07 |
| A-14 | Two outlets access each other's records | 404 / empty for a sister outlet without membership | `auth-matrix`, `org-isolation`, refund-check boundary tests | VERIFIED COMPLETE | E-02 |
| A-15 | Report generated while transactions post | reports read committed rows; totals reconcile (`analytics-p5` net sales ↔ items) | `analytics-p5`, `reports` | VERIFIED COMPLETE | E-08 |
| A-16 | Conflicting webhook events | captured after failed → recovery; capture on paid-elsewhere → anomaly never applied | `webhooks-reconciliation`, `idempotency-refunds` | VERIFIED COMPLETE | E-03 |
| A-17 | Clock moves backward / forward | sessions / grants / PIN lockouts use server time, monotonic in the DB sense: a backwards step never revives an expired session or extends a lockout wrongly | `tests/auth/clock-skew.test.ts` (new) | VERIFIED COMPLETE | E-11 |
| A-18 | Printer fails after settlement | payment stands; print job FAILED; reprint allowed with reason | `bill-printing`, `integrations-p7` | VERIFIED COMPLETE | E-05 |
| A-19 | Backup completes with inconsistent data | `VACUUM INTO` is a consistent snapshot; integrity + migration history + SHA-256 verified before keep; `db-verify` invariants after restore | `backup`, `financialIntegrity` | VERIFIED COMPLETE | E-10 |
| A-20 | AI recommendation on incomplete cost data | no AI write path; costed figures carry completeness flags (unpriced materials, estimated recipes) | `recipes`, `coders-cafe-recipes` | VERIFIED COMPLETE | E-04 |
