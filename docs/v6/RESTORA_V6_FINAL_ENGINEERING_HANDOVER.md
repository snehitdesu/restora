# RESTORA V6 final engineering handover

Updated 2026-11-14 09:45 IST. Every claim has a row in `RESTORA_V6_EXECUTION_TRACKER.md` (command, exit code, counts);
status per requirement: `RESTORA_V6_PRODUCTION_READINESS_MATRIX.md`.

## 1. Executive summary

**Release status: NOT READY.** The approved V6 engineering scope is implemented and automatically tested, except
three items: Sync V2 (blocked on a numbering decision), customer retention analytics (no screen exists), and
ACC-D4 (not reproduced). What keeps RESTORA from release are the external gates. These are an independent
penetration test, physical hardware, a clean-VM desktop install with a signed installer, provider-level backup
restore, qualified compliance reviews, a restaurant pilot and your authorization. **ENGINEERING COMPLETE** is not
claimed, because of the three items above.

**Increment 15 was explicitly excluded** by the Owner and was not implemented. Razorpay checkout stays retired and
nothing about its activation changed.

## 2. Repository

| | |
|---|---|
| Worktree | `C:\Users\cheta\Documents\restora-worktrees\mega-engineering`. The protected RC.5 checkout, AppData and the test VM data were not touched. The VM's PostgreSQL binaries were used read-only, with disposable data directories deleted after each run |
| Branch / HEAD | `feat/password-recovery`. Local commits only: nothing pushed, merged or deployed |
| V6 commits (this programme) | 3b `8bb7e91` · 3c `9d2fe33` · 4 `6bd7b96` · 5 `6934bbf` · 6 `60388e9` · 7 `c8e0d6b` · 8 `e0321f3` · 10 `07c6ede` · 12 `e164ed5`, `ff4cd86`, `a4127ed` · 13 `0793879` · 14 `5c542b1` · OBS-V6-01 `5bfd7c8` · 11 `6ebfe62`, `5288b3a`, `108a0fb`, `aa1965f`, `28efb51` · 15 excluded `b84269b` · 16 `a5f75eb`, `3ce2725` · PERF `e0f5f36` · KOT residual `97ea625` · 11 (screens) `98f357f`, `37c2745`, `908aa9f`, `1c10873`, `e8f3ae2`, `9110730`, `2b16ce0` · client null fix `d276c0d` · docs `6ccdda7`, `34d452b`, `99c6b93` and this commit |
| Migrations added | `20261114100000_kot_round`, `20261114140000_printer_profile`, `20261114160000_receipt_templates`, `20261114180000_forecasting` (both databases; additive; PostgreSQL `migrate diff` clean; upgrade path PASS) |

## 3. Increments

| # | Status | Evidence |
|---|---|---|
| 1–3 | Verified earlier (`1a682d4`, `90eec0f`, `42b810b`); KOT residual fixed `97ea625` | PostgreSQL loop 5 × 26/26, 0 serialization failures |
| 3b | VERIFIED L2–L4 (paper pending) | SQLite 3,570; PostgreSQL 2,473 / 0 failed; browser 159/159 |
| 3c | TESTED L2–L4 (paper pending) | PostgreSQL 2,543 / 0 failed; browser |
| 4 | TESTED L2, L3 | Real foreign ids all 404; static ratchet. **No database RLS** |
| 5 | VERIFIED L2–L4 | Cashier 403 on 16 finance reads; till day completes |
| 6 | TESTED L2, L4 | One Owner under concurrent first run; OWNREC-001/002 |
| 6b | REDEFINED 2026-11-16: keep existing authentication (Better Auth rejected). Qualification items open: see `docs/security/AUTHENTICATION_FINAL_SIGNOFF_2026-11-16.md` | AUTH-01/02 committed (`a0188ec`); AUTH-03..08 uncommitted, awaiting approval |
| 7 | TESTED L2, L3 | 8-till race, split-share race, 4,500 seeded split cases |
| 8 | TESTED L2–L4 | Golden receipts unchanged; TEMPLATE-001/002 |
| 9 (ACC-D4) | NOT REPRODUCED | 36 dev-build loads on PostgreSQL, including slow APIs: 0 errors. Root cause not established |
| 10 | TESTED L2–L4 | FORECAST-001/002 |
| 11 | TESTED L4 | Every Unverified inventory row now has a passing browser spec, except: customer retention / campaign analytics (no screen exists; Partial) and hosted support-authorized recovery (B-05). RECON-002 found and the fix closed a client defect (`d276c0d`) |
| 12 | VERIFIED L2, L4 | 17 detail routes show Not found; the sweep found and fixed 3 real gaps |
| 13 | TESTED L2, L3 | D-4 recorded |
| 14 | TESTED; activation BLOCKED (bucket, scheduler) | AWS SigV4 example reproduced |
| **15** | **EXPLICITLY EXCLUDED** | Not implemented |
| 16 | Cloud Mode TESTED L5 (unpacked build); Sync V2 BLOCKED | Cloud E2E 4/4 plus 15 desktop flows; Sync V2 needs per-device numbering decided by you and a tax reviewer |
| 17 | Checklist done; physical run BLOCKED | `HARDWARE_QUALIFICATION_CHECKLIST.md` |
| 18 | IN PROGRESS | This document, the matrix |

## 4. Test runs (counts from the logs)

| Run | Result |
|---|---|
| SQLite full suite | 3,570 (3b) · 3,592 (3c–7) · 302 files (8–14). Every failure was an assertion of old behaviour or a registry count, fixed and re-run green |
| PostgreSQL 16 | 2,473 / 2,543 / 2,580 passed. The final batch's 2 assertion failures were fixed. OBS run: 5 files passed, plus the round-send residual, which was then fixed (loop 5 × 26/26) |
| Production build | exit 0 (05:57, 06:35, 07:24) |
| Browser, full suite | 169 passed, 4 failed (05:57). The 4 were 3 spec defects plus the B-17 gaps; all fixed. Targeted reruns: 17/20 then 9/9. **Final run at `5169f7c`: 176 passed, 0 failed** |
| SQLite, final full suite | **At `5169f7c`: 308 files, 3,655 passed, 0 failed** |
| Desktop build + E2E | Build exit 0. 15 existing desktop flows passed. Cloud Mode 4/4 |
| Performance baseline (SQLite) | Order + KOTs p95 127 ms. Payment + settlement p95 127 ms. Bill p95 25 ms. Sales summary p95 5 ms. Forecast p95 38 ms |
| **Final tree (`d276c0d` + spec fix)** | SQLite **3,656 passed, 0 failed** (308 files). Browser **191 passed, 1 failed**: the failure was a spec ordering assumption in RECON-001, fixed and re-run with the spec that triggers it (9/9). The full browser suite was not repeated after that spec-only fix |
| Skipped | 13 (SQLite) / 54–64 (PostgreSQL): provider-specific or desktop-only files, by design |

## 5. Assessment by area

- **Financial integrity.** No overpayment or double settlement under 2- to 8-way races on both databases. Split shares are exact to the paisa. Refund caps and idempotency hold. Templates cannot change amounts. Kitchen sends no longer fail with 503 under bursts.
- **Authentication, authorization and tenant isolation.** Cashier least privilege is fixed. The route authorization sweep is green. Cross-tenant access with real ids returns 404. Unknown and foreign ids are indistinguishable on detail routes. `settings.receipts` is Owner and Admin only. Better Auth was evaluated and rejected (2026-11-16); RESTORA keeps its own authentication (AUTH-01..08). There is no database RLS.
- **Offline and sync.** Desktop works offline (local mode). Cloud Mode is a thin client: nothing is stored locally, and an offline page reconnects automatically. Sync V2 (offline two-way) is not built and is blocked. The product statement is unchanged: online means hosted, offline means desktop.
- **Desktop and hardware.** The unpacked build is tested. The clean-VM install, upgrade and uninstall are not run, and there is no signed installer. No printing has been done on paper.
- **Backup and DR.** The desktop backup and restore suites pass. There is no provider-level PostgreSQL restore rehearsal: no `pg_dump` is available, and provider access is external.
- **Performance and observability.** A local baseline is measured; there are no production measurements. OBS-V6-01 is verified on PostgreSQL.

## 6. Owner actions, in order of impact

1. Decisions: ~~Better Auth gate B~~ (decided 2026-11-16: keep existing authentication); approval to commit AUTH-03..08; per-device invoice and KOT numbering for Sync V2 (with a tax reviewer); D-4, loyalty points on partial refunds (a default is recorded).
2. Hosting: export bucket and scheduler (`DURABLE_EXPORTS_AND_SCHEDULER.md`); hosted Owner bootstrap (B-01).
3. Hardware session (`HARDWARE_QUALIFICATION_CHECKLIST.md`); a clean Windows VM approved for this work; a code-signing certificate.
4. Independent penetration test; tax and legal reviews (`COMPLIANCE_REVIEW_PACKAGE.md`).
5. Staging acceptance with a cooperating restaurant (`RESTAURANT_ACCEPTANCE_TEST_PACKAGE.md`).

## 7. Runbooks

| Scenario | Document |
|---|---|
| Payment failure, wrong money | `docs/incident-response.md` §4 |
| Cloud outage, database down | `docs/incident-response.md`, `docs/production-runbook.md` §4 |
| Database corruption, failed migration | `docs/database-recovery-and-migrations.md`, `docs/production-runbook.md` §3–4 |
| Failed deployment, rollback | `docs/production-hardening/rollback-runbook.md` |
| Printer failure | `docs/handover/epson-usb-printer-setup.md`, `HARDWARE_QUALIFICATION_CHECKLIST.md` |
| Backup or restore failure | `docs/handover/backup-and-recovery-procedure.md` |
| Security incident, breach | `docs/incident-response.md` §4–5 |
| Owner recovery failure | `docs/password-recovery.md`, `/recover/support` |
| Desktop crash, disk full, Cloud Mode offline | `docs/v6/DESKTOP_OPERATIONS_RUNBOOK.md` (not rehearsed on a clean machine) |
| Sync failure | Not applicable until Sync V2 exists |

## 8. Release gates

| Gate | Status |
|---|---|
| 1 Functional | NOT TESTED in full: every inventory row has a browser spec except retention analytics (no screen) and hosted support recovery (B-05); Sync V2 is blocked. Final tree: SQLite 3,656 / 0; browser 191 / 1 (spec ordering, fixed and re-checked) |
| 2 Financial integrity | PASS (automated L2, L3); a real-day reconciliation awaits the pilot |
| 3 Security | BLOCKED (independent penetration test) |
| 4 Database | PASS (both databases; migrations clean; upgrade path) |
| 5 Offline and sync | BLOCKED (Sync V2) |
| 6 Desktop | BLOCKED (clean VM, signed installer); unpacked build tested |
| 7 Hardware | BLOCKED (devices) |
| 8 Backup / DR | BLOCKED (provider-level restore rehearsal) |
| 9 Performance | NOT TESTED in production (local baseline only) |
| 10 Infrastructure | NOT TESTED (no deployment in scope) |
| 11 Monitoring | NOT TESTED end-to-end (OBS-V6-01 verified) |
| 12 Compliance | BLOCKED (qualified reviews) |
| 13 Pilot | BLOCKED |
| 14 Release authorization | BLOCKED (Owner) |

**Recommendation:** do not release. Next engineering steps:

- One more full browser run to show 192 / 0 after the RECON-001 spec fix (optional; the fix is spec-only).
- Sync V2 once numbering is decided.
