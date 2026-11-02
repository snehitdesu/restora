# RESTORA Desktop 1.0.0-rc.5: artifact record (identity verified, NOT published, release checks NOT RUN)

Record written 2026-11-02 from the files themselves. Nothing was installed, uploaded, published or deployed. The
statements in the root-level RC5 documents of 1 Nov 2026 (`RC5-RELEASE-QUALIFICATION-FINAL.md` and others) are not
repeated here unless checked: they call the installers "signed" (they are not, below) and report test results that
have no CI run behind them.

## Identity

| Item | Value |
|---|---|
| Source | `engineering/mega` at `cf26efd` with the `desktop/scripts/build.mjs` change that was committed three minutes after the build as `54cd145` (2026-11-01 12:48 IST). The exact working tree at build time is not recorded |
| Version | 1.0.0-rc.5 in `package.json` at `54cd145` and in the Windows version resource of both executables (ProductName RESTORA) |
| Migrations in that source | 39, newest `20261102100000_staff_pin_terminals` |
| Built | 2026-11-01 12:45 IST, `.next-desktop/standalone/dist-desktop/` |
| CI | none on `cf26efd` / `54cd145` (they were pushed with later commits; CI ran on later heads only) |

## Artifacts

| File | Bytes | SHA-256 | Authenticode |
|---|---|---|---|
| `RESTORA-Setup-1.0.0-rc.5.exe` | 138,371,933 | `b4d93952842ef1ebc1e55f12722dd07c3f2291bd9f0f84a9af078c2cc2c8d94f` | NotSigned |
| `RESTORA-Portable-1.0.0-rc.5.exe` | 138,159,333 | `4b0013987fbdd74d2f31e2867b4596fc55569b423a30fd5a2d53fdbde8333dea` | NotSigned |

These are the checksums the root-level RC5 documents name. Check on another PC with
`certutil -hashfile RESTORA-Setup-1.0.0-rc.5.exe SHA256`.

**Do not distribute the other files named rc.5** in `dist-desktop/` (`RESTORA-Setup-1.0.0-rc.5.exe` 138,371,990 bytes,
SHA-256 `604cd8f0a406ef8542767f39e024ed426940aabc458bcd948969786e7f102f21`, built 13:36; `RESTORA-Portable-1.0.0-rc.5.exe`
138,159,334 bytes, `54a97ea77ef50cfed667fa40f55e0c9cfbc873ae5af6345616e77c159485a68f`, built 14:45): later rebuilds
after `c543ca5`, never recorded, same version label.

## What rc.5 does not contain

`HEAD` of `engineering/mega` is 21 commits newer (41 migrations): the onboarding "setup completed" state, the Coders'
Cafe first-run import of the owner's menu, recipes, stock and suppliers, and the onboarding fixes are **not** in rc.5.
A café installation that should start with the Coders' Cafe data needs a newer build.

## Release checks

| Check | Status |
|---|---|
| Identity (size, SHA-256, version resource, signature) | PASS, 2026-11-02 |
| Clean Windows install, upgrade from rc.4 with data preserved, POS → KOT → bill → payment → stock on the installed build (`docs/handover/clean-windows-vm-test-checklist.md`) | NOT RUN: no clean Windows machine |
| Hosted for download | NO: the only GitHub release is a draft `v1.0.0-rc.1` in a private repository |
