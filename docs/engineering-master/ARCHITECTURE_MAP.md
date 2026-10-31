# ARCHITECTURE_MAP

Where things live, for this pass. Not a rewrite of `ARCHITECTURE.md`.

## Runtime

- Hosted: Next.js 15 App Router, Node runtime for APIs, Prisma 6, PostgreSQL 16 in production (not used here).
- Desktop: Electron 44 + loopback Next.js + SQLite in `%APPDATA%\Aharos`. `AHAROS_DESKTOP=1`.
- Tests: Vitest, per-process SQLite, `migrate deploy`.

## Auth (after WS07)

```
Browser cookie aharos_session (httpOnly, SHA-256 at rest)
    → validateSession (absolute + idle; both revoke)
    → buildAccessContext from Membership rows (every request)
    → ROLE_PERMISSIONS / assertCan

Browser cookie aharos_terminal (httpOnly, SHA-256 at rest, 365 d)
    → resolveTerminal
    → PIN switch / profiles / in-place approve only
```

Password login and PIN switch both call `createSession`. PIN sessions set `authMethod=PIN` and `terminalId`. `requireFreshAuth` is password-only.

## Money / stock invariants (existing; E-03/E-04 re-ran)

- Idempotency-Key on money and stock creates.
- Payment status compare-and-set; SUCCESS never exceeds payable; refunds never exceed refundable.
- `InventoryLedger` and `AuditLog` append-only (DB triggers).
- `financialIntegrity.ts` stored-state rules.
- Discount limits cashier 5% / manager 20% / admin 100% / owner unlimited, measured on the whole bill. Above the cashier limit: `DISCOUNT_LIMIT` + optional PIN approval (`order.discount` only).

## Split-brain (desktop + hosted)

- Cloud Sync: cloud owns QR/guest orders; desktop owns counter orders; `mirrorGuard` routes actions on mirrored rows to the cloud.
- **Staff PIN, Terminal, PinApproval rows are local to whichever database the process uses. They are not in the sync wire.** A PIN set on hosted is absent on the desktop until someone sets it there too.

## Licensing / SaaS / AI

Unchanged this pass. Desktop edition hides deferred features (`lib/edition.ts`). No AI write path. No subscription billing (D-21).

## WS07 data

- `StaffPin` 1:1 User. `Terminal` per outlet. `PinApproval` one-shot. `Session.authMethod`, `Session.terminalId`.
- Migrations: `prisma/migrations/20261102100000_staff_pin_terminals` (SQLite, applied in tests) and `prisma/postgres/migrations/20261102100000_staff_pin_terminals` (not applied here).
