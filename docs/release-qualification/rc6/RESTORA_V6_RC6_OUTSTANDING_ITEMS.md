# RESTORA V6 RC.6 — Outstanding Qualification Items

| | |
|---|---|
| Release | RESTORA V6 RC.6, `1.0.0-rc.6`, Windows 11 x64 |
| Register date | 2026-11-18 |
| Current decision | **QUALIFIED FOR INTERNAL TESTING — NOT READY FOR PRODUCTION** |
| Companion | `RESTORA_V6_RC6_RELEASE_QUALIFICATION_REPORT.md`, `RESTORA_V6_RC6_TEST_MATRIX.md` |

## Gates

| Gate | Items that must close |
|---|---|
| Promotion to **QUALIFIED FOR RELEASE CANDIDATE DISTRIBUTION** | OI-01, OI-02, OI-03, OI-04, OI-11 |
| Promotion to **CONDITIONALLY READY FOR PRODUCTION** | All RC items above, plus OI-05, OI-06, OI-07, OI-08, OI-09, OI-12 and OI-13. OI-10 must be closed, or printing explicitly excluded from the release promise |

Rules that apply to every item:

- Every item closes only with **recorded evidence**: command output, logs, hashes, screenshots or file listings, stored with this folder or referenced from it.
- A tester statement alone does not close an item.
- All work uses synthetic data only. Installer, upgrade and downgrade runs go on an isolated machine or VM, never on the protected host or its data.

## Register

### OI-01: Root cause of DEF-01 (`MODULE_NOT_FOUND` on 50 routes)

| | |
|---|---|
| Gate | RC distribution |
| Severity | Major |
| Related | T-34, R-1 |
| Dependency | A clean Windows machine or VM |

**Current state.** In the first portable session, `server.log` holds 100 `MODULE_NOT_FOUND` errors (50 back-office route modules, each followed by `_error.js`). The files exist in the package and in the extraction. The errors did not recur in the five later sessions. The cause is unknown.

**Required action:**

1. Reproduce on a clean machine with an empty `%TEMP%`. Launch the portable exe once and open every back-office route during the first session.
2. Repeat with the installer build.
3. Inspect the portable extraction lifecycle (fixed directory `3MF9xE2YXgJqGlkJsEEBmKGFi23`), overlapping launches, and the timing of antivirus scans.
4. Fix if reproduced. Otherwise record the conditions under which it does not reproduce.

**Acceptance.** Either:

- a root cause, a fix and a clean first-session `server.log` on both builds; or
- a documented non-reproduction across at least three clean first runs per build, with any residual risk accepted by the Owner.

### OI-02: Automated evidence for build commit `4e181ea`

| | |
|---|---|
| Gate | RC distribution |
| Related | T-35, T-36, T-37, R-5 |
| Dependency | CI run (needs push/PR approval) or a machine with at least 4 GB free RAM |

**Current state.** No unit, desktop E2E or packaged-verification result is recorded for `4e181ea`. The last recorded desktop run was on `75a07a0`: desktop + security, 152 passed, 0 failed, 1 skipped.

**Required action:** run each of the following and record its results:

- `npm test`, or at minimum `tests/desktop`, `tests/security` and `tests/auth`;
- `npm run desktop:e2e`, including `mode-choice.spec.ts`, `recovery.spec.ts` and `cloud.spec.ts`;
- `npm run desktop:verify` against the **same** RC.6 executables (hashes in the main report §5.1).

**Acceptance.** All green, or failures triaged. The results must reference the commit and the artifact SHA-256.

### OI-03: Upgrade RC.5 → RC.6 with data

| | |
|---|---|
| Gate | RC distribution |
| Severity | Critical path (existing installations) |
| Related | T-29, R-2 |
| Dependency | Isolated VM; Owner approval for the installer rehearsal |

**Current state.** NOT TESTED on packaged builds. Only the L2 unit equivalents exist (`upgrade-restore.test.ts`, `rc1-owner-recovery.test.ts`, `auth06-downgrade-guard.test.ts`).

**Required action:**

1. On an isolated machine, install RC.5 (hash-verified against `docs/desktop-release-rc5.md`).
2. Create synthetic data: orders, bills, payments and a backup.
3. Install RC.6 over it.

**Acceptance:**

- A pre-migration backup is created and verified.
- The pending migrations are applied.
- The Owner signs in, including the password-scheme upgrade.
- Data counts match before and after.
- `integrity_check` returns ok and `foreign_key_check` returns 0.
- Logs and screenshots are archived.

### OI-04: Installer qualification with captured evidence

| | |
|---|---|
| Gate | RC distribution |
| Related | T-22 to T-27, R-4 |
| Dependency | The second Windows machine or a clean VM |

**Current state.** The tester reports PASS for installation, first launch, restart, Windows-restart persistence and backup/restore, and a successful uninstall. No evidence is available.

**Required action.** Repeat the run and capture:

- the SHA-256 of the copied installer (must equal `3af9873a8081fb741672d17f7fc59224e428876ef73a7dd54a770cc26bc81122`);
- the Windows edition and build, and the account type;
- the SmartScreen prompt;
- the installation path;
- `%APPDATA%\Aharos\logs\main.log` and `server.log`;
- the backup manifests;
- screenshots of the dashboard, POS and KDS.

**Acceptance.** Every T-22 to T-26 row is re-graded from M-R to M-L or A.

### OI-05: Downgrade refusal on packaged builds

| | |
|---|---|
| Gate | Production |
| Related | T-30 |
| Dependency | Isolated VM |

**Current state.** NOT TESTED (W5).

**Required action.** After OI-03, install an older build over the RC.6 data.

**Acceptance:**

- A refusal message is shown.
- The database is byte-unchanged (hash before and after).
- Reinstalling RC.6 opens the data normally.

### OI-06: Uninstall data retention and cleanup

| | |
|---|---|
| Gate | Production |
| Related | T-27, R-7 |
| Dependency | Isolated VM |

**Current state.** PARTIAL. The uninstall is reported successful; retention was not checked.

**Required action.** Uninstall, then record:

- that `%APPDATA%\Aharos` (database and backups) is kept, as configured by `deleteAppDataOnUninstall: false`;
- that the program files and shortcuts are removed;
- that the uninstall entry is removed.

Then reinstall and open the existing data.

**Acceptance.** Data is kept and reopened, and the Owner signs in. The Owner-facing documentation states how to delete data deliberately.

### OI-07: Authenticode code signing

| | |
|---|---|
| Gate | Production |
| Severity | Release blocker |
| Related | T-28, DEF-02, R-3 |
| Dependency | Procurement of a code-signing certificate (OV or EV), with Owner approval and key custody |

**Current state.** FAIL: both executables are NotSigned.

**Required action.** Obtain the certificate, then build with `CSC_LINK` / `CSC_KEY_PASSWORD` and timestamping.

**Acceptance.** `Get-AuthenticodeSignature` returns `Valid` with the RESTORA publisher on Setup and Portable, and the SmartScreen behaviour is documented.

### OI-08: Packaged security checks (W8–W10)

| | |
|---|---|
| Gate | Production |
| Related | T-37 |
| Dependency | Isolated machine; may be covered by `desktop:verify` (OI-02) |

**Current state.** NOT TESTED on RC.6.

**Required action and acceptance:**

- **Host header:** a foreign `Host` gets 421 on pages and on the sign-in API.
- **Loopback only:** the server is unreachable from another LAN host.
- **Cookies:** cookies carry `HttpOnly`, `SameSite=Lax` and `Secure`.
- **Sign-out:** sign-out and revoke-everywhere end the session.
- **Fuses and asar:** fuses are confirmed in the executable, and a tampered asar is refused.

### OI-09: Cloud mode and mode-page interruption on the packaged build

| | |
|---|---|
| Gate | Production |
| Related | T-02 |
| Dependency | Isolated machine; synthetic hosted account (no production credentials) |

**Current state.** PARTIAL. Only the Local choice was exercised on the artifact.

**Required action:**

- Choose Cloud: confirm no local database is created and the app runs against a non-production origin.
- Close the mode page: confirm the next start asks again.
- Kill the process on the mode page: confirm the next start asks again.

**Acceptance.** The behaviour matches `docs/v6/DESKTOP_CLOUD_ACCEPTANCE.md` (first-run mode selection), with evidence.

### OI-10: Physical printer qualification

| | |
|---|---|
| Gate | Production, if printing is in the release promise |
| Related | T-38, WRN-01 |
| Dependency | Printer hardware on an isolated machine |

**Current state.** NOT TESTED (W13).

**Required action.** Print KOT and receipt jobs to the supported printer over USB and network.

**Acceptance.** Correct output, and no stuck or duplicated jobs.

Also: confirm that WRN-01 (`Print agent: fetch failed`) appears only during planned server stops. Optionally, pause the agent during a restore.

### OI-11: RC.6 release record and checksum manifest

| | |
|---|---|
| Gate | RC distribution |
| Related | OBS-04, OBS-05 |
| Dependency | None |

**Current state.** No `docs/desktop-release-rc6.md` or SHA256SUMS exists. `docs/release/DESKTOP_RELEASE_QUALIFICATION.md` (2026-11-16) still says "no package exists".

**Required action:**

- Publish the artifact names, sizes and SHA-256 values (main report §5.1).
- Record the source commit and the build host.
- Update the desktop qualification record to point to this report.
- Remove or archive the six untracked `*.before-*-fix` files (OBS-02).

**Acceptance.** The release record is committed, and the hashes match the distributed files.

### OI-12: Production deployment and onboarding checks

| | |
|---|---|
| Gate | Production |
| Related | WRN-02, WRN-03, R-8, R-9 |
| Dependency | Owner decisions |

**Required action.** Define and verify each of the following:

- **Distribution channel:** the download host publishes the SHA-256 next to each file.
- **Unsigned-installer guidance:** what users see and do, until OI-07 closes.
- **Onboarding checklist:**
  - set the seller GSTIN before tax is charged (WRN-03);
  - verify the Owner email and consider a second Owner (WRN-02);
  - store the recovery codes;
  - choose the backup destination.
- **Support process** for owner lockout.

**Acceptance.** Checklist approved by the Owner; distribution verified end to end with a hash check.

### OI-13: Restore with transactional data

| | |
|---|---|
| Gate | Production |
| Related | T-20 |
| Dependency | Isolated machine |

**Current state.** The restore was demonstrated only with setup-time data: the menu and tables. The restored backup predates any POS activity.

**Required action:**

1. Create orders, KOTs, bills and payments.
2. Take a backup.
3. Make further changes.
4. Restore the backup.

**Acceptance:**

- Post-restore counts and totals equal the backup-time values.
- The invoice and KOT numbering continues correctly.
- `integrity_check` returns ok and `foreign_key_check` returns 0.

## Observations to track (non-gating)

| ID | Observation | Suggested action |
|---|---|---|
| OBS-01 | Warm start to first page takes 18–25 s; `backup-status` is logged as a slow request (1.6–2.9 s) on every start | Profile the start sequence and the `backup-status` route |
| OBS-03 | Sign-in is required after a restore | Mention it in the restore dialog and the Owner guide |
| OBS-06 | The tester's raw evidence (SQLite output, process-tree listing) is not archived | Archive raw evidence for every future run |
| R-6 | Crash tolerance was shown only for an idle termination | Add a termination test during a write and during migration (W7) |
