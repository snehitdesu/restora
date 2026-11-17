# Browser and desktop qualification

| | |
|---|---|
| Date | 2026-11-16 |
| Tree | `engineering/mega` @ `0e847bc` + uncommitted working tree |
| Related | `DESKTOP_RELEASE_QUALIFICATION.md` (W1–W14 procedure), `docs/security/AUTH06_ROLLBACK_COMPATIBILITY.md` |
| **Verdict** | **NOT RUN at L4 (browser) and L5 (packaged) on this tree.** Both need a production build (≥ 3–4 GB free; this PC has < 1 GB). This session added automated packaged-app and browser checks that CI will execute; clean-Windows qualification has no authorized machine → **NOT RUN** |

## 1. Browser (L4)

Framework: Playwright, `playwright.config.ts` (`next start` production build, `NODE_ENV=production`, Chromium), 66 spec files
in `e2e/`, run by CI `web-e2e` (SQLite) and `web-e2e-postgres` (PG16).

| Requirement | Spec(s) | Status |
|---|---|---|
| Sign-in / sign-out, wrong password, early-submit safety | `login.spec.ts`, `session.spec.ts` | NOT RUN (CI) |
| Cookie attributes in a real browser: `HttpOnly`, **`SameSite=Lax`, `Secure`, `Path=/`** (last three added this session) | `login.spec.ts` LOGIN-001 | NOT RUN (CI) |
| Session persistence / expiry / revoke-everywhere | `session.spec.ts`, `multi-device.spec.ts` | NOT RUN (CI) |
| Re-auth (step-up) | `reauth.spec.ts` | NOT RUN (CI) |
| Protected routes, `next=` return | `login.spec.ts` LOGIN-003..005 | NOT RUN (CI) |
| RBAC | `rbac.spec.ts` | NOT RUN (CI) |
| Security headers (CSP, nosniff, frame) | `security-headers.spec.ts` | NOT RUN (CI) |
| CSRF / Origin / Host validation | Route level: `tests/api/same-origin.test.ts`, `origin-policy.test.ts` (**PASS**, L2). Browser level: SameSite=Lax asserted above; cross-origin POST from a real foreign page is staging S23 | L2 PASS; L4 PARTIAL (CI) |
| Navigation, forms, validation, loading, persistence after refresh | `nav-after-save`, `quality-sweep`, module specs (POS, KDS, reservations, inventory, procurement, billing…) | NOT RUN (CI) |
| Owner recovery, password lifecycle | `owner-recovery.spec.ts`, `password-lifecycle.spec.ts` | NOT RUN (CI) |

## 2. Windows package (L5)

| Item | Before | This session (uncommitted) | Status |
|---|---|---|---|
| Unpacked build + fuses + asar integrity + upgrade + launch attacks + lifecycle + restaurant day | CI `desktop`: `electron-builder --dir` + `desktop:verify` | Unchanged | NOT RUN on this tree |
| **NSIS installer** | Configured in `electron-builder.yml`, **never built in CI** | `electron-builder --win --prepackaged dist-desktop/win-unpacked --publish never` after `desktop:verify`, so the installer contains exactly the verified, fused folder | NOT RUN (CI) |
| Release artifacts + integrity | None uploaded for Windows | `SHA256SUMS.txt` for `RESTORA-Setup-*.exe` + `RESTORA-Portable-*.exe`; artifact `restora-windows-x64` (14 days, `if-no-files-found: error`) | NOT RUN (CI) |
| Signing | Unsigned unless `WIN_CSC_LINK` secret set | Unchanged. **Do not describe the installer as signed** | P2-24 |
| Installer install / uninstall behaviour | — | Not automatable in CI without installing on the runner; W1, W6 on a clean machine | NOT RUN |

## 3. Desktop security in the packaged app

| Check | Automated where | Status |
|---|---|---|
| Fuses (`runAsNode`, `NODE_OPTIONS`, `--inspect` off; cookie encryption; only-asar; embedded asar integrity) | `desktop:verify` | NOT RUN on this tree (CI) |
| `ELECTRON_RUN_AS_NODE`, `NODE_OPTIONS --require`, `--inspect`, `--remote-debugging-port` refused | `desktop:verify` | NOT RUN (CI) |
| Tampered `app.asar` refused | `desktop:verify` | NOT RUN (CI) |
| **Foreign Host → 421** on a page and on `POST /api/auth/login`; `localhost` served (W8 / D3, DNS rebinding) | `desktop:verify` (**added this session**; raw `node:http` request with a forged `Host`) | NOT RUN (CI) |
| **Session cookie `HttpOnly` + `SameSite=Lax`** as set by the packaged server (W10) | `desktop:verify` (**added this session**) | NOT RUN (CI) |
| Loopback-only listener (W9: unreachable from another LAN machine) | Manual (needs a second machine) | NOT RUN |
| Install secret protected by DPAPI | `desktop:verify` | NOT RUN (CI) |
| Downgrade refusal: older app vs newer DB → refused, DB unchanged | L2: `tests/desktop/auth06-downgrade-guard.test.ts`, `upgrade-restore.test.ts` (**PASS**). L5: W5 | L2 PASS; L5 NOT RUN |

## 4. AUTH-06 packaged upgrade (Phase 3 §6.4)

| Step | Evidence | Status |
|---|---|---|
| 1–4. Previous-release DB upgraded by the real binary; Owner signs in | `desktop:verify` "upgrade" (previous release = 9 migrations, bcrypt Owner) | NOT RUN on this tree (CI) |
| 5. Hash upgraded to scrypt after sign-in | L2: `tests/auth/password-hashing.test.ts`, `password-rollback-compat.test.ts` (**PASS**). Packaged: not asserted by `desktop:verify` (the DB is read after stop for rows, not the hash) | L2 PASS; L5 W4 manual |
| 6–8. Older build against the post-AUTH-06 DB → clean refusal; DB and hash intact | L2: `auth06-downgrade-guard.test.ts` (**PASS**). Packaged: W5 | L2 PASS; L5 NOT RUN |
| 9. Recovery / forward upgrade: reinstall current → works | W5 | NOT RUN |
| Hashing never weakened for rollback | `AUTH06_ROLLBACK_COMPATIBILITY.md` (forward-only) | Policy PASS |

A supported previous **packaged** release (rc.5 / rc.6 installer) is required for the true W4/W5; `desktop:verify` uses a
reconstructed previous-release database, which is close but not an installer-to-installer upgrade.

## 5. Clean Windows (Phase 3 §6.5)

**NOT RUN.** No isolated Windows machine is authorized (the café PC holds real data; the protected RC.5 VM is
off-limits without approval). Checklist W1–W14: `DESKTOP_RELEASE_QUALIFICATION.md` §3. Required: a Windows 10/11
machine or VM with ≥ 8 GB free, the CI `restora-windows-x64` artifact, synthetic data only.
