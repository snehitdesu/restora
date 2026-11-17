# Desktop Cloud Mode and Sync V2: architecture and acceptance (V6 increment 16)

| | |
|---|---|
| Status 2026-11-14 | **Desktop Cloud Mode IMPLEMENTED** (`a5f75eb`: `desktop/main/cloudMode.ts`, `main.ts`, `static/mode.html`, `static/offline.html`, `preload/mode.ts`); policy unit-tested; desktop E2E CLOUD-01..04 written (results in the tracker). **Sync V2: NOT BUILT, BLOCKED** on per-device document numbering (Owner + tax reviewer) |
| Source | `docs/cloud-sync-status.md` (what exists, 2026-11-12) and the V6 prompt §6.17 / §8 |
| Product statement until built | **Online: hosted (browser). Offline: RESTORA Desktop. Not both for the same restaurant.** No screen, document or sales text may say otherwise |
| Why not built in V6 | It changes the Electron trust boundary (Cloud Mode) and invoicing, stock costing and the day close (Sync V2): each needs desktop packaging, clean-VM installs and financial reconciliation tests that this environment cannot run end to end (desktop builds and the clean-VM gates are outside it; see the external dependency register). Shipping it untested would be worse than not shipping it |

## 1. Two separate deliverables

| | Desktop Cloud Mode (thin client) | Sync V2 (offline-first two-way sync) |
|---|---|---|
| What | The installed app works on the hosted restaurant: same sign-in, same data, nothing stored locally | The desktop keeps selling offline and the cloud catches up |
| Data on the computer | None | A full writable copy |
| Size | Weeks | Months; entity by entity |
| Order | First | Only after Cloud Mode is in use |
| Never | A database client, `DATABASE_URL` or any local copy in Cloud Mode | Copying database files, SQLite on a shared folder, desktops connecting to the hosted PostgreSQL |

Exactly one sync engine exists: the current link (`src/server/sync/*`, *exists*, switched off in the desktop edition)
is the base Sync V2 extends. No second engine is introduced.

## 2. Desktop Cloud Mode

**Design** (*cloud-sync-status.md §3*): `desktop/main/config.ts` gets `mode: "local" | "cloud"` and `cloudOrigin`
(https only); in cloud mode the window loads `${cloudOrigin}/login`, no local server, database, migrations, backup
schedule or print agent run, and **no privileged preload** is loaded for the remote origin (backups and local printing
stay local-mode only). Navigation outside the origin is refused (the existing `isAppUrl` / `isAllowedRendererRequest`
take the origin as a parameter).

**First-run mode selection** (`needsModeChoice` in `desktop/main/cloudMode.ts`, called from `boot()` in
`desktop/main/main.ts`):

- **No mode chosen and no restaurant database → mode selection is required.** The Local/Cloud page (`static/mode.html`)
  opens before any secret check, port, database, migration, server, backup schedule or print agent. `config.json` is
  written before the question, so whether the install is brand-new is decided by `config.mode` being absent, not by
  whether `config.json` was just created.
- **Closing or interrupting mode selection → the user must choose again.** Closing the mode page exits the app
  (`Mode choice closed before completion; exiting`) with no mode saved and no database created; a first run killed or
  crashed on that page leaves the same state. The next start shows the mode page again; it never silently becomes a
  local restaurant.
- **Existing installations with a database keep backward-compatible local behavior.** Every install made before Cloud
  Mode has a restaurant database and no `mode`: it is never asked, and `resolveDesktopMode` treats the missing mode as
  `local`. An install that has already chosen a mode is never asked at start-up either.
- **Cloud mode creates no local database.** Choosing cloud saves `mode: "cloud"` and `cloudOrigin` only; `boot()`
  returns before the secret, DB tool, migrations or server run, so no database file and no `DATABASE_URL` exist (DC-02).
  Choosing local saves `mode: "local"`; the empty database is then created and migrated and the setup wizard opens.

Tests (2026-11-17; results not yet recorded): `tests/desktop/cloud-mode.test.ts` (policy),
`desktop/e2e/mode-choice.spec.ts` (close, kill and re-ask on the real app; local choice creates the database and opens
setup; a chosen mode with a database is not asked again),
`desktop/e2e/cloud.spec.ts` (cloud mode, no database). The packaged-exe check (`desktop/scripts/verify-package.ts`)
cannot click the mode page, so it pre-writes `mode: "local"` through the app's config module before its first-run and
early-crash launches.

**Security model.**

- Session: the hosted session cookie (HttpOnly, Secure, SameSite) lives in the app's own persistent partition; logout
  revokes only this device's session (hosted `/api/auth/logout`).
- No IPC bridge is exposed to remote content; `contextIsolation`, `sandbox`, `nodeIntegration: false` unchanged
  (*exists* for local mode, `desktop/main/main.ts`).
- Certificate errors are never bypassed; the origin is fixed in config, not taken from a page.
- Offline: the existing splash error page with "No connection to RESTORA cloud" and retry, never a blank window and
  never a silent switch to local data.

**Acceptance (DC-01..DC-12).** Covered by code + tests on 2026-11-14: DC-01, DC-02, DC-07, DC-09, DC-10, DC-11 (policy
unit tests; desktop E2E CLOUD-01..04 against a loopback stand-in for the hosted site). Not covered: DC-03..DC-06 and
DC-08 need the real hosted application in the loop; DC-12 needs a clean Windows VM.

| ID | Test | Evidence required |
|---|---|---|
| DC-01 | First run offers "new local restaurant" / "connect to RESTORA cloud", with the data-ownership text | Desktop E2E + screenshot |
| DC-02 | Cloud mode creates no database file and no `DATABASE_URL` in the app's environment or files | File-system scan in desktop E2E |
| DC-03 | Same identity, organization and permissions as the browser (Owner, Manager, Cashier) | Desktop E2E vs. a browser session on one hosted test server |
| DC-04 | An order placed on the desktop is visible at once in a browser session, and the reverse | E2E |
| DC-05 | Kitchen ticket, payment and finance views match the browser | E2E |
| DC-06 | Desktop sign-out revokes only its own session | E2E (other sessions still valid) |
| DC-07 | Remote content gets no preload API (`window.restora*` undefined), and navigation off-origin is refused | `tests/desktop/shell-policy.test.ts` + E2E |
| DC-08 | Session expiry while open → sign-in page, no data loss on the server | E2E |
| DC-09 | Internet lost → offline page with retry; restored → continues; nothing is written locally | E2E with a network toggle |
| DC-10 | Restart in cloud mode returns to the hosted sign-in / session | E2E |
| DC-11 | Switching to local mode needs confirmation and moves or merges nothing | E2E |
| DC-12 | Clean-VM install, upgrade from RC.5 (local mode untouched), uninstall | Clean Windows VM (external) |

## 3. Sync V2 protocol (design)

**Transport and identity** (*exists*): paired device, revocable per-device bearer credential (SHA-256 stored), AES-GCM
at rest under the OS key store, single-flight runner with back-off.

**Outbox (desktop).** Every local write that must reach the cloud appends a `SyncOperation` in the **same transaction**
as the business write: `opId` (UUID, stable across retries), `deviceId`, `entity`, `entityId`, `kind`, payload,
`localSeq` (strictly increasing per device), `createdAt`. A write that commits has its operation; a write that rolls
back has none. (*Exists* for three mirrored-order actions; V2 generalizes it.)

**Inbox (cloud).** `SyncOpReceipt(deviceId, opId)` unique: an operation is applied at most once; a replay returns the
stored result (*exists* for three actions). The cloud applies a device's operations in `localSeq` order; a gap stops
that device's queue (no out-of-order application) until the missing operation arrives.

**Acknowledgement.** The desktop marks an operation sent only when the cloud's receipt for that `opId` is in the
response; a lost response is a retry of the same `opId` (idempotent).

**Pull.** Per-entity cursors (monotonic server sequence), not timestamps; tombstones for deletions; older states never
replace newer ones (*exists* for online orders).

**Failure classes.**

| Class | Example | Handling |
|---|---|---|
| Transient | Network, 5xx, 429, cloud outage | Exponential back-off with jitter, capped; queue kept |
| Auth | Credential revoked or expired | Stop, show "re-pair this device"; queue kept, nothing dropped |
| Permanent | Validation refused, entity gone, permission lost | Dead letter: the operation leaves the queue for a review list with the reason; a person resolves it; it never blocks later independent operations of other entities |
| Conflict | The cloud changed the same thing | Per-entity rule below; unresolved → review list |

**Conflict policy (per entity).**

| Entity | Rule |
|---|---|
| Menu, prices, tables, staff, settings | Cloud wins; the desktop receives |
| Orders created on the desktop | Desktop owns until settled; the cloud receives the settled order |
| Payments | Never merged: the side that took the money owns the payment; duplicates are impossible by `opId` |
| Invoice / KOT / token numbers | Issued from a **per-device series** (prefix by device) so two writers never collide; gap-free per series |
| Stock ledger | Append-only on both sides; costs recomputed in posting order on the cloud; counts are cloud-authoritative |
| Day close | Cannot close while a device has unsent operations for that business day |

**Large backlog / partial batch.** Batches of at most N operations in `localSeq` order; each operation succeeds or
fails on its own; the response lists receipts per `opId`; the desktop removes only acknowledged ones.

**Recovery.** After restart, crash or reconnection the queue resumes from the first unacknowledged `localSeq`. Daily
verification totals (orders, payments, stock value per business day) are compared both sides; a difference blocks the
day close and is reported.

**Observability.** Queue depth, oldest unsent age, dead letters, last successful sync per device: shown on the device
and on the hosted Devices screen; alerts above thresholds (`server/observability`).

**Sync acceptance (SY-01..SY-14; all NOT STARTED).** Interrupted sync; duplicate delivery; replay; out-of-order
arrival; concurrent edit (each conflict rule); idempotency under lost responses; retry / back-off; dead letter;
credential expiry; cloud outage for a business day; device restart mid-batch; database restart; 10,000-operation
backlog; partial batch failure; then per-day reconciliation equal on both sides.

## 4. Dependencies

Cloud Mode: desktop build and packaging in an environment with ≥ 4 GB free RAM, a clean Windows VM, a hosted test
server with synthetic data. Sync V2: Cloud Mode in use first; per-device document series agreed with the Owner and a
tax reviewer (invoice numbering); financial reconciliation tests on both databases.
