# RESTORA Desktop 1.0.0-rc.6 (cloud printing build): artifact record (UNVERIFIED test build)

Written 2026-11-24 from the file itself.

| Item | Value |
|---|---|
| Source | `feat/cloud-print-stations` at `00400ad` |
| Version | 1.0.0-rc.6 |
| Built | 2026-11-23, `dist-desktop-cloud/` |
| Checks run | full test suite 4,441 passed on `2d7d825`; focused print, security, ops and db suites on `00400ad`; 44/44 packaged-app checks (`desktop/scripts/verify-package.ts`) |
| Checks NOT run | clean Windows machine checklist for this build; paper test of cloud print stations on a real printer |

| File | Bytes | SHA-256 | Authenticode |
|---|---|---|---|
| `RESTORA-Setup-1.0.0-rc.6.exe` | 139,673,199 | `500e8f254806a58003722c367301032596389453c3d0f7916552943c64bef91d` | NotSigned |

Check on another PC with `certutil -hashfile RESTORA-Setup-1.0.0-rc.6.exe SHA256`. Only the installer is hosted (release
bucket `restora-releases`, key `releases/1.0.0-rc.6/RESTORA-Setup-1.0.0-rc.6.exe`); no portable build is offered.
