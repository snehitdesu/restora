# RESTORA Desktop: preview build of 2026-10-25 (NOT a release)

This is a **preview build of uncommitted work** on `feat/desktop-edition-phase1` (base `9f38b98`). It exists to run
the release checks; it must not be given to Coders' Cafe or uploaded. The real release candidate (`1.0.0-rc.2`) is
built from a clean checkout of the approved commit, following `docs/desktop-release.md` ("One version, one binary").
The version was overridden for this build only (`-c.extraMetadata.version`); `package.json` still says `1.0.0-rc.1`.

## Artifacts (in the worktree's `dist-desktop/`, not distributed)

| File | Bytes | SHA-256 | Signed |
|---|---|---|---|
| `RESTORA-Setup-1.0.0-preview.20261025.exe` | 138,163,696 | `204a3b405456d69d0d2ee25558c12ffc283ef5d45af49fa3e5b4edb2bdf44583` | No |
| `RESTORA-Portable-1.0.0-preview.20261025.exe` | 137,951,554 | `28a022be6c5ccbdf893f21b3dd191ebaf36279e51203b422dc7e51a8359567ba` | No |

## Release checks (Phase 7)

| # | Check | Result |
|---|---|---|
| 1 | Intended diff | Working tree only, uncommitted; reviewed in `docs/desktop-first-handoff.md` |
| 2 | Typecheck | Clean |
| 3 | Lint | Clean (one pre-existing rule-definition notice in an untouched test, only in this worktree's lint mode) |
| 4 | SQLite suite | 214 files, 2605 passed, 11 skipped, 0 failed |
| 5 | PostgreSQL suite | 2540 passed, 76 skipped (desktop-only), 0 failed |
| 6 | Desktop E2E | 10/10 |
| 7 | Packaged smoke (`desktop:verify`) | 42/42, three consecutive runs, the last on this exact package |
| 8 | Migrations | Fresh database fully migrated; previous-release database upgraded with rows unchanged; Phase 0 copy of the real installed database 28 → 32 with 0 row changes |
| 9 | Installer identity | appId `com.aharos.desktop`, `Aharos.exe`, `%APPDATA%\Aharos`, per-user NSIS, data kept on uninstall (`tests/desktop/identity-freeze.test.ts`) |
| 10 | Build installer | Built (preview version, see above) |
| 11 | Installer file integrity | SHA-256 above (PowerShell `Get-FileHash`) |
| 12 | Install on a clean environment | **BLOCKED**: no clean Windows machine; running the installer here would upgrade the owner's real installation |
| 13 | Upgrade from the prior version | Packaged upgrade check PASS; real installer-over-rc.1 **BLOCKED** (12) |
| 14 | Application start-up | PASS (packaged); portable exe started on a throwaway data folder, migrated, reached the setup wizard |
| 15 | Login | PASS (packaged: 4 roles) |
| 16 | POS → KOT → billing → payment → inventory | PASS (packaged restaurant day, stock checked to the gram) |
| 17 | Offline operation | Partial (loopback only, external requests blocked); network-off service **manual** |
| 18 | Backup / restore | PASS (desktop E2E restore; verified automatic and pre-migration backups) |
| 19 | Unresolved warnings | Unsigned (SmartScreen warns); portable shares the installed data folder; recipes and prices unverified; printers untested |
| 20 | Release notes | Below |

Web build and web E2E were also run (the POS screen is shared): build OK, 160/160 tests across 6 shards.

## What changed since 1.0.0-rc.1 (for the rc.2 release notes)

- Desktop-first edition: customer QR ordering, online gateways, Cloud Sync, ordering platforms, phone apps, growth
  campaigns and hosted endpoints are switched off in RESTORA Desktop (code and tables kept, `docs/archived-features.md`).
- Kitchen-voided items leave the bill only through a manager (password re-confirmed, audited, optional waste write-off).
- A brand-new installation killed in its first seconds can no longer end up unable to start (two fixes).
- A second launch exits immediately without disturbing the running copy.
- The marketing website is a separate app (`website/`).
