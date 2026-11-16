# Desktop release qualification (Windows)

| | |
|---|---|
| Date | 2026-11-16 |
| Build under qualification | `engineering/mega` working tree (`1.0.0-rc.6` + AUTH-03..08 + AUTH-06 guard) |
| Verdict | **NOT QUALIFIED.** No package of this tree exists: `build/desktop` and `dist-desktop` date from 2026-11-01. A fresh package and a clean-Windows run are required |
| Historical | RC.5 installer runs in the protected VM (`docs/production-hardening/windows-install-upgrade-report.md`, `windows-verification-report.md`); they qualify RC.5, not this build |

## 1. Why it could not run here

`desktop:dist` needs `next build` (≥ 3–4 GB) and electron-builder. The PC has ~0.8 GB free and a real RESTORA install in
`%APPDATA%\Aharos` that must not be touched. The protected test VM must not be used without approval.

## 2. Installer and release integrity (audited from configuration)

| Item | Finding |
|---|---|
| Format | NSIS assisted installer (`oneClick: false`, per-user `perMachine: false`) + portable exe (`electron-builder.yml`) |
| Artifacts | `RESTORA-Setup-${version}.exe`, `RESTORA-Portable-${version}.exe` |
| Signing | **Unsigned** unless `CSC_LINK` / `CSC_KEY_PASSWORD` are supplied at build time. No certificate is available → SmartScreen "unknown publisher" warning. **Do not describe the installer as signed** |
| Updates | **No auto-updater** (`publish: null`). Updates = run the newer installer. Integrity of downloads: publish SHA-256 next to each file (the `desktop:verify` step checks the package; a release manifest pattern exists: `docs/desktop-release-rc4-manifest.json`) |
| Uninstall | `deleteAppDataOnUninstall: false`: restaurant data and backups stay in `%APPDATA%\Aharos` |
| Data migration | `dbtool migrate` at every start: verified pre-migration backup → forward migrations in one transaction each |
| Downgrade | Refused by every build since 2026-10-04 when the DB has unknown migrations; with the AUTH-06 marker this now covers the password-scheme hazard (`AUTH06_ROLLBACK_COMPATIBILITY.md`) |
| Versioning | `package.json` version → artifact name; app reports it in the manifest of each backup |

## 3. Qualification checklist (to run on a clean Windows 10/11 machine, synthetic data only)

Procedure reference: `docs/handover/clean-windows-vm-test-checklist.md`, `docs/install-upgrade-verification.md`.
CI's `desktop` job (windows-latest) already runs `desktop:build`, `desktop:e2e` (unpacked) and `desktop:verify`.
Those are automated L5-partial evidence once the tree goes through CI.

| # | Check | Status |
|---|---|---|
| W1 | Fresh install → first start → DB initialised → setup wizard → Owner created | NOT RUN |
| W2 | Local operation: order → KOT → bill → payment (cash) → report | NOT RUN |
| W3 | Restart: app closed and reopened, session behaviour, data present | NOT RUN |
| W4 | Upgrade from rc.5 / rc.6 installer with data → pre-migration backup created, the 8 migrations added after rc.6 applied (`business_day_rules` … `cyclic_tokens`, then the AUTH-06 marker), Owner signs in (bcrypt → scrypt upgrade) | NOT RUN (L2 equivalent PASS: `upgrade-restore`, `rc1-owner-recovery`, `auth06-downgrade-guard`) |
| W5 | **Downgrade**: install rc.6 over the upgraded data → refusal message, DB untouched, reinstall current → works | NOT RUN (L2 PASS) |
| W6 | Uninstall → data kept; reinstall → same data, Owner signs in | NOT RUN |
| W7 | Interrupted update (kill during migration) → next start recovers / refuses with "restore a backup" | NOT RUN (L2 PASS; `1012210` fix for a killed first start) |
| W8 | **Host / DNS rebinding**: `curl -H "Host: attacker.example:<port>" http://127.0.0.1:<port>/login` → **421**; state-changing POST with foreign Host/Origin → 421/403, no audit row; same with `localhost` / `127.0.0.1` → normal (D3) | NOT RUN |
| W9 | Server reachable only on loopback: from another LAN machine `http://<pc-ip>:<port>` → connection refused | NOT RUN |
| W10 | Cookies in the packaged app: `HttpOnly`, `SameSite=Lax`, `Secure`; sign-out / revoke-everywhere ends the session | NOT RUN |
| W11 | No crash / unhandled rejection over a 30-minute session; graceful shutdown; log reviewed | NOT RUN |
| W12 | Corrupt DB file at start → refusal with guidance, backups intact | NOT RUN (L2 PASS) |
| W13 | Printer (Epson USB / network) if included in the release promise | NOT RUN (hardware) |
| W14 | SmartScreen behaviour of the unsigned installer documented with screenshots for the owner | NOT RUN |

## 4. Needed

- A Windows machine or VM with ≥ 8 GB free RAM, **not** the café PC and not the protected RC.5 VM unless approved.
- Owner approval to build the package there (or a CI run that uploads the package as an artifact).
- Optional: a code-signing certificate, if a signed installer is a launch requirement.
