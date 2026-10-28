# RESTORA — controlled pilot readiness (Phase 5A)

Prepared 2026-10-28 on `fix/windows-release-gates` @ `743f0a2`. **Preparation only.** Nothing was deployed, no production
system was opened, and no real restaurant data was used. **Pilot execution (5B): AWAITING APPROVAL** (and blocked by the
items in §6).

## 1. What the pilot is

One restaurant, one Windows counter PC, **RESTORA Desktop RC.5 running standalone and offline** on its local SQLite
database. This is the only configuration the current code serves to a desktop install.

The desktop edition **does not serve** these features (code and tables kept, switched off by
`src/server/config/edition.ts`, enforced by `tests/desktop/edition-boundary.test.ts`): cloud sync, guest QR ordering,
online payments, growth (campaigns, loyalty offers), ordering platforms, mobile apps, hosted operations. The pilot
therefore does **not** depend on the hosted Next.js API, Neon PostgreSQL, SBI or QR cards.

## 2. Architecture readiness (5.1)

| Component | State | Evidence | Pilot impact |
|---|---|---|---|
| Windows desktop app (Electron shell, local Next.js server, SQLite) | Automated gates PASS on `743f0a2` (Run 2, Node 24). Node 22 rerun in progress. **Installer, upgrade and clean install not yet verified** | `windows-verification-report.md`, `windows-install-upgrade-report.md` | In scope; release gate |
| Local SQLite, migrations, pre-migration backup, rollback on a failed upgrade | Automated PASS (migrator, upgrade-restore tests, `desktop:verify` upgrade case) | same | In scope |
| Backups (scheduled, on quit, manual, second copy to a USB drive), owner-only restore | Automated PASS (desktop E2E, durable / backup tests). Installed-app drill pending (Phase 3.5) | `reliability-findings.md` | In scope |
| Counter payments (cash, card terminal, UPI at the till): staff-attested, verified locally | PASS (SQLite + PostgreSQL suites) | `financial-integrity.md`, `rc5-release-qualification.md` | In scope |
| Printers (Windows printer path), cash drawer | Software path tested; **physical hardware not tested** | `windows-verification-report.md` §6 | In scope; **BLOCKED (hardware)** until tested |
| Hosted Next.js API (Vercel) | Not part of the desktop pilot. Production/Preview DB isolation, backup, schema audit: open P0s | `docs/final-release-blockers.md` #1–#3 | Out of scope |
| Neon PostgreSQL | Not used by the desktop pilot. **RLS not implemented** (design only); required before a second, mutually untrusted organization shares a database | `docs/postgres-rls.md` | Out of scope; blocker for any multi-tenant hosted pilot |
| Desktop/cloud pairing, offline outbox, sync | Implemented and tested in the hosted edition (at-least-once delivery, idempotent apply); **not served** by the desktop edition | `reliability-findings.md` §2.2 | Out of scope |
| Guest QR ordering | Not served on desktop. Hosted: legacy derivable tokens in Production at `a80caa9`; rotation runbook ready, not executed | `docs/qr-token-rotation.md` | Out of scope |
| Online payment (SBI UPI) | **BLOCKED on SBI**: no specification, no UAT access; `sbi_upi` refuses every call | `docs/sbi-upi-integration.md` | Out of scope |
| Rate limiting across instances | `RATE_LIMIT_STORE=database` available; desktop uses `memory` (one process, loopback only) | `docs/production-infrastructure.md` §2 | Not applicable to desktop |
| Background jobs | Desktop: in-process (backups, housekeeping, drawer kick, print agent). Hosted payment-recovery scheduler: not configured | `docs/desktop-architecture.md` §0 | Desktop jobs in scope |
| Monitoring | Desktop: local logs (`<data>\logs\main.log`, `startup.jsonl`), backup status file. **No remote monitoring or alerting** of a desktop install | `desktop/main/main.ts` | Pilot must use a manual daily check (§5) |
| Code signing | **None.** Unsigned installer, SmartScreen warning | `windows-verification-report.md` §7 | Owner decision (§6) |

## 3. Pilot scope

**Supported in the pilot:** first-run setup with Owner recovery codes; staff accounts and roles (Owner, Manager, Cashier,
Kitchen); menu, recipes, materials, units; purchase orders, goods receipts, stock ledger; counter POS orders; KOT / KDS;
cash, card-terminal and till-UPI payments (staff-attested); split bills; discounts within the approved limits (cashier 5%,
manager 20%, Owner 100%); cancellations and refunds with a required reason; day close and money desk; reports and exports;
local backups with a second copy on a USB drive; Owner-only restore.

**Disabled or not offered:** guest QR ordering, online payment and any gateway refund, cloud sync and HQ dashboards,
ordering-platform integrations, customer messages (WhatsApp / email / SMS), growth campaigns, mobile apps, automatic
updates.

**Mocked anywhere?** No mock or emulator provider may be enabled in the pilot. The desktop edition does not offer them;
a hosted build refuses `mock` / `upi_emulator` unless `ALLOW_MOCK_PROVIDERS=true`, which must stay unset.

## 4. Configuration checklist (5.2), desktop pilot

Review only. No secret is displayed or copied into this repository.

| Item | Desktop pilot requirement | Status |
|---|---|---|
| Installer identity | RC.5 NSIS installer, SHA-256 recorded, built from the reviewed commit, qualified in a VM | Pending (Phase 3 / 4) |
| Signing | Signed with a legitimate certificate, or the Owner accepts an unsigned pilot in writing | **Decision required** |
| Install scope | Per-user vs all-users chosen and recorded. The existing laptop install is all-users (`C:\Program Files\Aharos`) | Decision required |
| Data folder | `%APPDATA%\Aharos` on the counter PC; `AHAROS_DATA_DIR` **not** set in production | To verify at install |
| Install secret | Generated per install; stored with DPAPI (`safeStorage`) | Automatic; verify `config.json` has no plaintext secret |
| Backups | Interval (2/4/6/12 h) chosen; second copy on a USB drive set by the Owner; first manual backup verified | To configure |
| Owner recovery codes | 10 codes printed and stored offline by the Owner at first run | To confirm |
| Discount limits | Approved values 5 / 20 / 100 (enforced by default) | Done (code) |
| Late-payment window, refund approvals | Not applicable without online payment | — |
| Printers | Receipt and kitchen printers chosen; test page printed | **Blocked (hardware)** |
| Time zone, currency, GST settings | Restaurant's real values entered by the Owner | Template §5 |
| Windows | Local account per staff role not required (app logins are separate), but the PC must lock when unattended; automatic sleep off during service | To confirm |
| Antivirus / Defender | Scan the installer; the app writes under `%APPDATA%` and loopback only | Pending (Phase 4.3) |

Hosted items (domain, HTTPS, `AUTH_SECRET`, webhook secrets, `TRUSTED_PROXY_HOPS`, Neon backups, RLS, QR base URL,
recovery scheduler, alerting) belong to a **hosted** pilot. They are listed in `docs/production-runbook.md` and
`docs/final-release-blockers.md` and stay **BLOCKED** until the P0 items there are closed.

## 5. Restaurant data verification templates (5.4)

Every row is **DRAFT** until the named person signs it. Synthetic data is never replaced with real data without the
Owner's approval.

| Area | What to verify | Verified by | Status |
|---|---|---|---|
| Menu and prices | Each item, variant, add-on and price against the printed menu | Owner | DRAFT |
| Tax | GST rate per item / category, inclusive vs exclusive, rounding on the bill | Owner + accountant | DRAFT |
| Recipes | Ingredient quantities per portion, yields, portion sizes (61 draft recipes for the café are estimates) | Chef | DRAFT |
| Materials and conversions | Purchase unit → stock unit → recipe unit factors | Chef + store keeper | DRAFT |
| Ingredient costs | Current purchase price per unit (54 ingredients have no price) | Owner | DRAFT |
| Allergens | Allergen flags per item | Chef | DRAFT |
| Suppliers | Name, contact, GSTIN, payment terms | Owner | DRAFT |
| Opening stock | Physical count on day 0, entered as opening stock | Store keeper + Manager | DRAFT |
| Staff and roles | One login per person; roles: Owner / Manager / Cashier / Kitchen; no shared logins | Owner | DRAFT |
| Kitchen stations | Station per category; KOT routing; printer per station | Chef | DRAFT |
| Receipt format | Name, address, GSTIN, FSSAI, footer; ₹ glyph prints | Owner | DRAFT (printer blocked) |
| Refund authorization | Who may refund (`payment.refund`); reasons required | Owner | DRAFT |
| Cash reconciliation | Opening float, counted cash at close, variance threshold | Owner + Manager | DRAFT |
| Daily closing | Steps in §5.1 below | Manager | DRAFT |

### 5.1 Daily operating procedure (pilot)

Opening: start RESTORA; check that **Backup Status** shows a backup from the last 24 h; print a test KOT; count and enter
the float. During service: confirm any "payment started but not confirmed" prompt at the counter **only after seeing the
money or the terminal slip** ("Received — confirm" attests the existing payment; it never charges again). Closing: money
desk count; day close; **Back Up Now**; check the USB copy succeeded; quit RESTORA (it takes a closing backup); take the
USB drive home on the agreed days.

## 6. Pilot blockers (all must be cleared or explicitly accepted)

| # | Blocker | Owner of the action |
|---|---|---|
| P1 | Clean install, RC.4 → RC.5 upgrade, uninstall/reinstall, crash and backup/restore drills in the VM (Phase 3) | Engineer (VM approved 2026-10-28; installer run awaits Checkpoint A evidence review) |
| P2 | Authentic RC.4 artifact (or the RC.1 → RC.5 path the café actually needs) | Owner (copy from the build machine) |
| P3 | Physical receipt printer and cash drawer acceptance (Phase 4.1) | Owner (hardware) + engineer |
| P4 | Signing decision: certificate, or written acceptance of an unsigned pilot | Owner |
| P5 | RC.5 version decision and a distinct, reviewed build (Checkpoint B / D) | Owner |
| P6 | Restaurant data templates (§5) signed | Owner, chef |
| P7 | Staff trained on the counter flow, refunds, day close and backups | Owner / Manager |

## 7. QR ordering and cloud sync (5.5)

**NOT APPLICABLE to the desktop pilot** (features not served by the desktop edition). For a future hosted pilot:
**BLOCKED**, because no isolated hosted environment (separate Preview database, controlled QR base URL, disposable
organization) exists. The test plan for that environment is in `production-rollout-plan.md` §4.

## 8. SBI UPI (5.3)

**BLOCKED (external).** As of `docs/sbi-upi-integration.md` (2026-10-20): no official API specification, no
status/callback/refund specification, no UAT access or credentials, merchant onboarding not complete. The adapter refuses
every call. Retry safety for refunds (`refundIdempotent`) must come from SBI's written documentation. Dependency and UAT
checklist: that document's §2, §3.1 and §5, unchanged. Nothing here is mocked as "integrated".
