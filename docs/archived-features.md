# Deferred features in RESTORA Desktop

RESTORA Desktop (`AHAROS_DESKTOP=1`, SQLite on `127.0.0.1`) is the core restaurant product: POS, billing,
KOT/KDS, inventory, recipes, purchasing, staff, finance, analytics, reports and backups. The customer-facing
and cloud features below are **deferred** in the desktop edition. Nothing was deleted:

- their code stays where it is and is still tested (with the feature re-enabled, see below);
- their database tables and migrations stay exactly as they are (the desktop migrator refuses a database whose
  migration history changed, so removing a table is never an option);
- existing rows (for example an old cloud link) are never revoked, deleted or rewritten.

The hosted (web) edition serves every feature, exactly as before. Source of truth: `src/lib/edition.ts`
(the switches) and `src/server/config/edition.ts` (which edition this process is).

## What "deferred" means

| Surface | In RESTORA Desktop |
|---|---|
| API mount or route | `404 {"code":"NotFoundError","message":"Unknown endpoint"}`, **before** authentication, rate limits or body parsing: it answers exactly like a route that does not exist. |
| Back-office page | Hidden from the menu; the page itself is a 404 (`gated()` checks the nav entry's `feature`). |
| Page outside the shell (phone apps, guest storefront) | 404 (`requireFeature()` is its first statement). |
| Part of a core screen | Hidden (Tables: QR codes; POS: coupon code; Customer: "Offers & referrals"; Finance: Aggregators tab; Integrations: gateway / platform kinds). |
| Service | Refuses new data for it (gateway payments, gateway / platform connections). |
| Background work | The Cloud Sync loop does not start; the worker skips gateway payment re-checks, ordering-platform pushes / retries and the nightly third-party POS re-pull; the daily growth jobs skip campaigns, feedback requests, offers and tiers; settlement skips referral rewards and feedback links. Core jobs (loyalty points, booking messages, daily summary, morning stock / dues alert, message and accounting retries, housekeeping, backup check, printing) run as before. Rows a skipped job would have touched are left exactly as they are. See `docs/desktop-architecture.md` §0. |
| Reconciliation | POS, gateway and aggregator reconciliation runs are 404. Daily cash reconciliation, vendor payment reconciliation, money desk close / reopen, drawer, expenses, vendor dues, tax summary and invoices are core. |

## The switches

| Switch | Covers |
|---|---|
| `cloudSync` | Linking a desktop to the hosted restaurant: `/api/cloud`, `/api/sync`, Settings › Cloud sync, the POS sync badge, the background sync loop, device-token sign-in. The mirrored-order guard stays on: it only protects orders that came from the cloud. |
| `guestQr` | Guest QR ordering: storefront pages `/t`, `/o`, `/f`, `/r`, `/u`; `/api/qr`; table and restaurant QR codes (`/api/master/tables/:id/qr*`, `/api/master/outlets/:id/common-qr*`); table QR scanning (`/tables/scan`, `/api/master/table-qr/scan`). Tables still get a QR token when created (one column, untouched). |
| `onlinePayments` | Online gateways (SBI UPI, UPI emulator, legacy Razorpay): a payment with a gateway `provider` is refused; PAYMENT connections are refused. Counter payments (cash, card terminal, till UPI), settlement, idempotency, refunds and the `env.ts` safety checks are core and unchanged. |
| `growth` | Coupons, campaigns, referrals, tiers, consent, guest feedback, growth settings: `/api/growth` and the Customers › Feedback / Loyalty & referrals / Coupons / Campaigns / Growth settings screens. Customers, segments and manual loyalty points (`/api/loyalty`) are core. |
| `aggregators` | Zomato / Swiggy payouts (Finance › Aggregators, `/api/finance/aggregators*`) and AGGREGATOR / third-party POS connections. |
| `mobileApps` | Captain and Manager phone apps (`/captain`, `/manager`, `/api/mobile`): phones cannot reach a desktop's `127.0.0.1` server. |
| `hostedOps` | Endpoints only a public server receives: provider webhooks (`/api/webhooks/*`) and Vercel Cron (`/api/cron/*`). The desktop runs the same maintenance in its in-process worker. |

## Re-enabling a feature

The server serves a deferred feature anyway when `AHAROS_DESKTOP_FEATURES` lists it (comma list of switch names,
for example `AHAROS_DESKTOP_FEATURES=cloudSync`). It can only enable (unknown names are ignored) and has no effect
on the hosted edition, which serves everything anyway. The test suites that keep the archived code covered
(`tests/sync/desktop-sync.test.ts`, the linked-desktop Tables tests) run this way.

**The installed app cannot set it.** The Electron main process starts the server with an allow-listed environment
(`desktop/main/policy.ts` `childEnv`), so a variable in the user's environment never reaches it and a shipped
RESTORA Desktop stays desktop-only. Bringing a feature back to installed copies is a code change: either remove it
from the desktop defaults in `src/lib/edition.ts`, or have `desktop/main/main.ts` pass `AHAROS_DESKTOP_FEATURES`
from a deliberate setting, in a new release.

If a desktop that was linked to the cloud starts with Cloud Sync off, start-up logs a warning with the number of
cloud links and queued / conflicting operations (`event: cloud_sync_dormant`). Nothing is sent, revoked or
deleted; re-enabling `cloudSync` is what drains the queue or disconnects.

## Tests

- `tests/config/edition.test.ts`: the switch itself.
- `tests/api/desktop-edition-routes.test.ts`: every deferred API is a 404 on the desktop (signed in or not),
  core APIs and a full counter sale still work, device tokens are ignored, gateway payments are refused; the
  hosted edition is unchanged.
- `tests/ui/desktop-edition.test.tsx`: menu, page gates and the core screens above.
- `tests/desktop/identity-freeze.test.ts`: installer identity, data folder and migration history are frozen.
- `tests/domain/desktop-edition-background.test.ts`: settlement hooks, kitchen / menu hooks, the worker and the daily
  jobs in both editions.
- `tests/desktop/edition-boundary.test.ts`: core paths never statically load the Cloud Sync client / loop or the
  platform push modules, and loading a deferred module does no work.
- `desktop/e2e/desktop.spec.ts`: in the real app, every menu entry loads and deferred URLs are 404.
