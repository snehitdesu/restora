# 12 — Windows desktop release plan

| Requirement | Plan | Status |
|---|---|---|
| Stable version | `1.0.0-rc.7` (DEF-01 fix), then `1.0.0` after pilot acceptance | RC.6 is internal testing only |
| Verified source | Annotated tag. CI builds from the tag (06 C-2) | No tags exist |
| Reproducible build | CI `desktop` job (`windows-latest`, Node 22, `npm ci`). The release notes record the run id, commit and lockfile hash | RC.6 was built locally from an uncommitted tree |
| Artifacts | `RESTORA-Setup-<v>.exe`, `RESTORA-Portable-<v>.exe` (only with DEF-01 fixed), `SHA256SUMS.txt` | — |
| Metadata / identity | `productName` RESTORA; `appId com.aharos.desktop`, `Aharos.exe` and `%APPDATA%\Aharos` **kept on purpose** so existing installs upgrade in place | Do not change |
| Signing | Authenticode OV or EV certificate with timestamping, through `WIN_CSC_*` production-environment secrets | **Blocked: no certificate (A-10)** |
| Hashes | CI SHA256SUMS. The download page shows the SHA-256 beside each file (OI-12) | — |
| Release notes | `docs/desktop-release-rc7.md`: changes since RC.5, migrations, known issues, hashes | — |
| Install / upgrade / recovery instructions | Existing: `docs/install-upgrade-verification.md`, `docs/handover/backup-and-recovery-procedure.md`, `docs/password-recovery.md`. Add unsigned-installer guidance until signing exists | Update for RC.7 |
| Desktop / backend compatibility | Local mode: none needed. Cloud mode and hybrid link: the cloud must be on RC.6 or later first (07) | Order: cloud before desktop cloud users |
| Distribution | The Antideploy bucket via `website/scripts/upload-release.ts`, which refuses a file whose name, size or SHA-256 differs from `release-manifest.json`. The manifest still names RC.5; **do not replace or delete the RC.5 file** | Manifest commit needs approval (A-13) |

## Rule

An unsigned, CI-unverified build is published only as "Release candidate, for pilot", never as production.
