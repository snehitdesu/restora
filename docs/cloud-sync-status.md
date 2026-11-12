# Desktop and cloud: what exists, what does not, and the path to one restaurant everywhere

Status as of 2026-11-12 (`feat/password-recovery`, 1.0.0-rc.6 work in progress). This document separates three
things that are easy to confuse:

1. **Hosted multi-device access**: built, the normal way to use one restaurant from many devices.
2. **"Cloud sync" as it exists in the code**: a one-way mirror of *online orders* to a linked desktop. Built,
   tested, and **switched off in the desktop edition**.
3. **A desktop that works on the hosted restaurant** (online mode) and **full offline synchronization**: not
   built. Designs and the remaining work are below.

Nothing here claims that an installed desktop and the hosted restaurant share data today. They do not.

## 1. What a restaurant can use today

| Need | Answer today |
|---|---|
| One restaurant on PC, laptop, Mac, phone, tablet | Hosted RESTORA in the browser. See `docs/multi-device-and-staff-access.md`. |
| Works with no internet at all | RESTORA Desktop: one computer, its own SQLite database, its own accounts. |
| Desktop app showing the hosted restaurant | Not built (section 3). Use the browser on that computer. |
| Desktop keeps selling offline and catches up with the cloud later | Not built (section 4). |
| Move an existing desktop restaurant (for example Coders' Cafe) into hosted | Not built; a deliberate one-time migration (section 5). Never automatic. |

## 2. The existing Cloud Sync code (built, deferred)

Code: `src/server/sync/*` (1,979 lines with the wire types and routes), `/api/sync` (hosted side), `/api/cloud`
(desktop side), Settings > Cloud sync. Tests: `tests/sync/*` (API, desktop cycle, error mapping, the Prisma
boundary). Switch: the `cloudSync` feature (`src/lib/edition.ts`); see `docs/archived-features.md`.

What it does:

- **Pairing.** A manager creates a short-lived single-use pairing code on the hosted POS, or signs in once from
  the desktop. The hosted side issues a revocable per-device credential (only its SHA-256 is stored). The desktop
  keeps it AES-256-GCM encrypted under the install secret held by the operating system key store; it never reaches
  the window, an IPC message, a log line or a config file. Devices can be listed and revoked from the hosted side.
- **Pull.** The desktop reads an incremental feed of the outlet's *online orders* (guest QR / ONLINE) and mirrors
  them into its SQLite file as a **cache**: deterministic ids, a record map, the cloud's own totals, no re-pricing,
  no stock consumption, no invoice. Re-mirroring is a no-op; an older state never replaces a newer one.
- **Push.** Only three staff actions on a mirrored order go back: accept, kitchen ticket progress, and payment
  (forwarded live, never recorded without the cloud's verification). Each carries a stable operation id that the
  cloud applies once (`SyncOpReceipt`), so a retry after a lost response cannot act twice. A conflict (for example
  the order was cancelled in the cloud) stays visible for a person; nothing is overwritten.
- **Everything else on a mirrored order is refused** on the desktop with an explanation (edit, discount, cancel,
  merge, refund: done on the hosted POS).

What it does **not** do:

- It does not copy the desktop's own counter sales, stock, purchasing, finance, staff or customers to the cloud.
- It does not copy the hosted menu, floor plan, staff or settings to the desktop (dishes and tables are matched by
  name / code; what cannot be matched is flagged).
- It is not a shared identity: the desktop keeps its own local users.
- It is therefore **not** "cloud sync" in the sense of one restaurant on every device, and must not be sold as
  that. The Settings screen is named for what it is: a link for online orders.

Availability:

| Edition | State |
|---|---|
| Hosted | `/api/sync` and the pairing screen are served (they are the cloud side of the link). |
| Installed desktop (RC builds) | **Off.** `/api/cloud`, the Settings entry, the POS badge and the background loop are not served, and the installed app cannot turn them on (`desktop/main/policy.ts` passes an allow-listed environment). Bringing it back is a code change in a new release. |

## 3. Desktop online mode ("connect to an existing RESTORA cloud restaurant")

**Goal.** The installed app, on a computer with internet, works on the hosted restaurant: the same sign-in, the
same organization and roles, the same data as every browser. No second restaurant, no local copy.

**Decision: a thin client.** In online mode the desktop window loads the hosted origin over HTTPS and nothing else.
The user signs in with their hosted account; the session cookie lives in the app's own browser profile. There is no
local server, no local database, no device credential and no synchronization. This satisfies every requirement by
construction:

| Requirement | How |
|---|---|
| Same identity, organization, permissions | It is the hosted sign-in; the server decides everything. |
| Reads and writes through authorized HTTPS APIs | The window can only talk to the hosted origin. |
| Desktop never connects to PostgreSQL | There is no database client in this mode. |
| `DATABASE_URL` never reaches the renderer | The desktop has no `DATABASE_URL` at all in this mode. |
| No second restaurant | Online mode never runs first-time setup or `bootstrapOwner`. |
| Desktop sign-out revokes its own session | The hosted `/api/auth/logout`, as in any browser. |

Rejected alternatives: pointing desktops at the hosted PostgreSQL (credentials on every till, no API
authorization, no audit of who did what); sharing a SQLite file on a network folder (corruption); extending the
order mirror into a general two-way sync (that is section 4, a much larger project).

**Why it is not in this branch.** The desktop shell is deliberately locked to one origin, its own local server
(`isAppUrl`, `isAllowedRendererRequest`, the IPC sender check `fromApp`, the preload bridge for printing and
backups). Online mode changes that security boundary, and the desktop release is under a NO-GO qualification
verdict whose gates (clean-VM install and upgrade, hardware, human sign-off) are independent of this work. A change
to the shell's trust boundary must be built, packaged and exercised end to end before it is merged; it was not
possible to run desktop builds in this session (memory limit), so shipping it untested would have been worse than
not shipping it.

**Remaining work (exact).**

1. `desktop/main/config.ts`: a `mode: "local" | "cloud"` and, for cloud, `cloudOrigin` (https only, validated with
   the same rules as `PUBLIC_BASE_URL`; default `https://restora-download.antideploy.app`). An existing
   `config.json` without `mode` is `local`: nothing changes for an installed restaurant.
2. `desktop/static/setup.html` + `preload-setup`: the first-run choice "Set up a new restaurant on this computer"
   / "Connect to an existing RESTORA cloud restaurant", with the data-ownership text below. Choosing cloud writes
   the config and creates **no** database.
3. `desktop/main/main.ts`: in cloud mode skip the DB tool, migrations, local server, backup schedule and print
   agent; set `origin = cloudOrigin`; load `${origin}/login`. Offline: show the existing splash error page with
   "No connection to RESTORA cloud" and a retry, never a blank window.
4. `desktop/main/policy.ts`: `isAppUrl` / `isAllowedRendererRequest` already take the origin as a parameter; add
   `assertHttpsOrigin`. In cloud mode load **no** privileged preload (`preload-app.js` exposes backups and local
   printing to the page): a remote page must not get local IPC. Printing uses the browser print path the hosted
   edition already has.
5. Menu: hide Backups / Restore / local Owner recovery in cloud mode; add "Switch to local mode..." behind a
   confirmation that explains nothing is merged.
6. Tests: `tests/desktop/shell-policy.test.ts` (origin validation, no preload in cloud mode, navigation outside
   the origin refused), and `desktop/e2e/cloud.spec.ts` against a locally started hosted-edition server on
   synthetic data covering the ten acceptance points (same identity, same organization, permissions, menu, order
   through the API, visible in a browser session, kitchen ticket, finance, sign-out revokes only its session, no
   database URL anywhere in the app's environment or files).
7. Packaging verification (`desktop:verify`) and the clean-VM gates, as for any desktop change.

**Text the user sees before choosing or switching** (data ownership):

> **Local restaurant**: everything is stored on this computer and works without internet. Only this computer can
> use it. Back it up from Settings > Backups.
>
> **RESTORA cloud restaurant**: everything is stored on the RESTORA server and is the same on every signed-in
> device. This computer needs internet. Nothing is stored here.
>
> Switching does not move or merge anything. A restaurant already on this computer stays here, untouched, and you
> can switch back to it.

## 4. Full offline synchronization (design; not started)

"The desktop keeps selling offline and the cloud catches up" means two writable copies of the same restaurant.
What that requires, and what the current schema does and does not have:

| Building block | Have | Missing |
|---|---|---|
| Device registration, pairing, revocation | Yes (`sync/device.ts`) | - |
| Authenticated sync transport, back-off, single flight | Yes (`cloudClient.ts`, `runner.ts`, `scheduler.ts`) | - |
| Idempotent apply with receipts | Yes for 3 operations (`SyncOpReceipt`) | Every other write |
| Outbound queue | Yes for mirrored-order actions (`SyncOperation`) | A change log for all local writes |
| Change tracking | Feed cursor over orders only | Per-table versions or an event log, on both sides |
| Ids valid on both sides | Deterministic mirror ids for cloud orders | Globally unique ids for desktop-created rows (cuid is fine), and **document numbers**: invoice / KOT / PO numbers are gap-free per outlet and financial year and cannot be issued by two writers. Needs per-device series or server-issued numbers on reconnect. |
| Deletions | None needed so far | Tombstones |
| Conflict rules | "Cloud owns online orders" | Per entity: menu and prices (cloud wins), stock ledger (append-only, both sides append; counts need a rule), payments (never merge; the side that took the money owns it), day close (cannot close while a device has unsynced sales) |
| Stock | - | The ledger is append-only with weighted average cost computed in order; interleaving two devices' movements changes cost history. Needs a posting order rule and re-costing on merge. |
| Interrupted sync recovery | Cursor + receipts | The same, generalized; verification totals per day |
| Audit | Both sides audit their own actions | A merged, ordered audit trail with device identity |
| Reconciliation | - | A per-day comparison (orders, payments, stock value) with a report of differences before a day can be closed |

This is a multi-month project that touches invoicing, stock costing and the day close, the three places where a
mistake is a financial-integrity defect. It should start only after hosted multi-device and desktop online mode are
in use, and be built entity by entity behind the existing `cloudSync` switch, each with its own conflict tests.
Until then the product statement is: **online: hosted; offline: desktop; not both for the same restaurant.**

Never, at any stage: copying database files between machines as "sync", a SQLite file on a shared folder, or
desktops connecting to the hosted PostgreSQL.

## 5. Moving a desktop restaurant to hosted (one-time migration; not built)

For a restaurant that started on the desktop and wants multi-device access. It is a migration with a cut-over, not
a sync: export from the desktop database at a closed business day, import into an **empty** hosted organization,
verify totals (orders, payments, stock value, vendor dues, invoice counters), then switch the desktop to online
mode. Accounts are recreated by invitation (password hashes can be carried, recovery codes cannot). It needs its
own tool, rehearsal on a copy, and the owner's sign-off. It is out of scope for this release and must never be
triggered by a sign-in or an email match.
