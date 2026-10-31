# DELIVERY_ARCHITECTURE: what each edition can deliver to Coders' Cafe

Code state read: HEAD `2503fb5` plus the uncommitted BUG-05/06 edits (`src/integrations/*` only; no edition or
routing code changed). Static reading of source, 31 Oct 2026. **No row below was re-executed in this pass.** The
"Evidence" column names the existing tests that cover the behaviour; their last recorded runs are historical
(`docs/acceptance-matrix-coders-cafe.md`, `TEST_EVIDENCE.md` E-07), not results on this code state.

## 1. The editions as built

| Mode | How it is selected | Database | Network reach | Source |
|---|---|---|---|---|
| **Desktop** (the shipped installer, `Aharos.exe`) | `AHAROS_DESKTOP=1`, set by the Electron main process | SQLite in `%APPDATA%\Aharos` | Server binds **127.0.0.1 only**; renderer blocks non-local requests | `src/server/config/edition.ts`, `desktop/main/main.ts:340`, `desktop/main/processes.ts:111` |
| **Hosted** | anything else | PostgreSQL (`prisma/postgres`) | Public HTTPS deployment | `src/lib/edition.ts` (`featureEnabled`: hosted serves everything) |
| **Hybrid (Desktop + Hosted, Cloud Sync)** | Desktop with `cloudSync` served, paired to a hosted restaurant | Both | Desktop pulls an authenticated feed from hosted | `src/server/sync/cloudFeed.ts`, `cloudClient.ts`, `src/lib/sync/wire.ts` |
| **LAN multi-terminal** | — | — | — | **Not built.** `docs/desktop-architecture.md` §7 "Planned"; `DECISION_LOG.md` D-08. Known blocker: middleware redirects use host `localhost`; needs LAN TLS, pairing, failover |

### The reported desktop gate is accurate, and it is universal for installed copies

`FEATURES = cloudSync, guestQr, onlinePayments, growth, aggregators, mobileApps, hostedOps`. Desktop serves **none**
of them unless `AHAROS_DESKTOP_FEATURES` re-enables one. The installed app **cannot** set that variable: the main
process starts the server with an allow-listed environment (`desktop/main/policy.ts` `childEnv`). A deferred API
answers `404 Unknown endpoint` before authentication.

### Reconciling with the earlier sync evidence

Earlier passes report Cloud Sync tests passing (E-07, 83 tests). Those suites run the server **with
`AHAROS_DESKTOP_FEATURES=cloudSync`** (`docs/archived-features.md`, "Re-enabling a feature"). So both statements are
true: the sync code works in tests, and no shipped desktop can use it. Shipping hybrid requires a code change
(remove `cloudSync` from the desktop defaults, or pass it from a deliberate setting) and a new release.

Even when enabled, sync is narrow: only orders with source `QR` or `ONLINE` are mirrored to the desktop, and the
desktop may send only `ACCEPT` and `KOT_STATUS` (`wire.ts` `SYNC_SOURCES`, `SYNC_ACTIONS`). Bills, payments and
settlement of those orders happen on the **hosted** POS. Captain/Manager phone-app orders (source `POS` on hosted)
are **not** mirrored, so a desktop counter and hosted phones would keep two separate order books.
`docs/desktop-architecture.md` §5E still calls cloud sync "Planned"; that sentence is out of date.

## 2. Capability matrix

Legend: **Served** / **404** (deferred) / **Not built**. Offline = works with the internet down.

| Capability | Desktop | Hosted | Hybrid | Required services | Offline | Evidence (historical) |
|---|---|---|---|---|---|---|
| POS, tables, modifiers, split bill, discounts, counter payments (cash / card terminal / till UPI), refunds, cancellations | Served | Served | Desktop side | DB | Desktop: yes. Hosted: no | `acceptance-matrix-coders-cafe.md` rows 2, 5 |
| KOT / KDS | Served | Served | Desktop; cloud orders via `ACCEPT`/`KOT_STATUS` | DB | Desktop: yes | rows 3, 4 |
| Reservations, inventory, recipes, procurement, finance, reports, exports, staff, roles, PINs | Served | Served | Desktop side | DB | Desktop: yes | rows 1, 6–8; `tests/auth/staff-pin.test.ts` |
| Backups / restore | Served (desktop scheduler) | Operator's PostgreSQL backups | Desktop | Disk | yes | row 11 |
| Printing: USB/Windows printer | Served (`WINDOWS` transport, desktop app spools; **no drawer kick**) | **No** path (needs the desktop print agent) | Desktop | Desktop app | yes | row 9 (simulated + recorder only) |
| Printing: network ESC/POS + drawer kick through printer | Served | Served (printer must be reachable from the server) | Desktop | LAN printer | Desktop: yes | row 9 (simulated only) |
| Guest QR ordering (`/t`, `/o`, `/api/qr`) | 404 | Served | Hosted; QR orders mirrored to desktop | Public HTTPS | no | `tests/api/desktop-edition-routes.test.ts`; `guest-routes.test.ts` |
| Online payment for QR orders | 404 | **Served but unavailable**: `sbi_upi` refuses every call (no SBI spec); Razorpay retired for new payments; `upi_emulator` / `mock` are test-only | same | SBI UAT + production access | no | `docs/sbi-upi-integration.md` §7; `env.ts` warnings |
| Captain / Manager phone apps | 404 (phones cannot reach 127.0.0.1) | Served | Hosted only, **separate order book** from the desktop counter | Public HTTPS | no | `archived-features.md` |
| Growth (coupons, campaigns, referrals, feedback) | 404 | Served | Hosted | Messaging providers for sends | partly | `tests/domain/desktop-edition-background.test.ts` |
| Aggregators / Petpooja | 404 | Served; adapters exist, **mock-only verified** | Hosted | Provider contracts + webhooks | no | E-23 (mock POS); BUG-05 |
| Provider webhooks, Vercel Cron | 404 (in-process worker instead) | Served | Hosted | Public endpoint | — | `archived-features.md` |
| LAN: second till / KDS / tablet on the same desktop data | **Not built** | n/a (every device is a browser on hosted) | Not built | LAN TLS, pairing | — | D-08 |

## 3. The guest QR payment gate (section 4 of the brief, verified in code)

`src/server/services/kitchenGate.ts`: a guest's own QR order (`source QR`, no staff creator) reaches the kitchen only
when **gateway-verified** payments cover its total. Every KOT path calls `assertKitchenReleasableTx` (POS accept,
captain, Cloud Sync acceptance, prepaid dispatch). There is deliberately **no staff override**, and counter payments
are refused while the order waits (`assertCounterPaymentAllowed`, code `ONLINE_PAYMENT_REQUIRED`). With no live
gateway, **guest QR ordering cannot complete an order today in any edition.** It is BLOCKED, not failed.

A "staff-confirmed counter payment" mode does not exist. Building it means changing this gate on purpose
(new order state, an authorized confirm action, kitchen-release policy, idempotent confirmation, cancel/refund
rules, guest-facing copy, tests), and it needs an explicit business decision first.

## 4. Recommendation: smallest existing architecture for the promised scope

There is no single existing mode that delivers **all** promised features **and** offline counter operation:

| If the owner requires… | Smallest existing architecture | Genuine new engineering |
|---|---|---|
| Core restaurant only (no guest QR, no phone apps) | **Desktop**, as shipped | None for scope; hardware + clean-machine qualification still open |
| Guest QR + phones + every feature, internet at the counter acceptable | **Hosted** for every device (counter, KDS, phones are browsers) | Network ESC/POS printer instead of USB (no USB path on hosted); a QR payment workflow (SBI live, or approved counter-confirm mode); public deployment + PostgreSQL verification |
| Guest QR, offline counter, phones not needed | **Hybrid** (Desktop + Hosted, Cloud Sync) | Ship `cloudSync` in a desktop release; QR payment workflow; hosted deployment + PostgreSQL verification; QR orders are billed on hosted (not on the desktop) |
| Phones **and** offline counter on one order book | Nothing existing | **LAN terminal mode** (D-08): LAN TLS, host-aware redirects, pairing, failover. Largest item |

Recommendation: decide the connectivity requirement first; everything else follows from it. Without a live gateway
or an approved counter-confirm mode, guest QR stays BLOCKED in every option.
