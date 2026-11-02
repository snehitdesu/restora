# Session handoff — 2026-11-02 (updated after the F1 / F2 fixes)

**Gate:** `docs/handover/deployment-gate-2026-11-02.md` (sections 1–14). **Audit:** `docs/handover/coders-cafe-audit-2026-11-02.md`
(data counts, acceptance numbers, findings F1–F6, feature matrix).
**Recommendation:** READY FOR CONTROLLED WINDOWS STAGING once the working tree is committed and CI is green on the new
SHA (build from that SHA); not ready for production.

## State

- Branch `engineering/mega`; HEAD = remote = PR #3 head `d7f739d`. PR #3 open, not merged. Nothing deployed or published.
- CI run 41370394891 on `d7f739d`: Linux, PostgreSQL, web E2E and Windows desktop jobs PASS; macOS FAIL (2 harness checks,
  fix prepared).
- Uncommitted, awaiting the owner's authorization: env isolation guard (+ no-echo fix), printed-receipt GST fix, macOS
  harness fix, `scripts/ops/desktop-backup-rehearsal.ts`, `scripts/ops/coders-cafe-acceptance.ts`, website manifests at
  RC5 + `docs/desktop-release-rc5.md`, tests, docs — and now the **F2 fix** (incl. migration
  `20261104100000_invoice_unclassified_tax` for SQLite and PostgreSQL) and the **F1 fix** (gate "Changes on 2026-11-02").
- Pushing triggers CI and a Vercel Preview attempt (currently cancelled by the project's Ignored Build Step).

## F1 / F2 (fixed in the working tree, verified locally)

- F1: the Menu screen's import now runs the reviewed Coders' Cafe importer (desktop only; preview, refusal on any
  conflict, per-record report). Tests: `tests/api/coders-cafe-menu-import.test.ts` 8/8, catalog UI 53/53.
- F2: tax charged without a GSTIN is kept as unclassified tax (never CGST / SGST) through invoice, credit notes, tax
  summary, reports, accounting export (balanced, own ledger, warning), reconciliation; direct sync waits for the
  accountant's ledger mapping. Tests: `tests/domain/tax-without-gstin.test.ts` 10/10.
- Acceptance on a disposable database: 31/31 (inventory tables in the audit §2). Regression groups, targeted `tsc` and
  `next lint`: gate row 1.2.

## Open decisions

- Owner / accountant: seller GSTIN + legal name, or the treatment of tax charged without a GSTIN (gate 6.6, 14.4).
- Chef approvals (124 dish + 25 batch drafts), stock count of the other materials, packaging prices, pending suppliers
  (gate 7.2–7.4, 14.5, 14.6).
- RC5 downloads: no public host; the recorded RC5 does not contain the Coders' Cafe import or these fixes.

## Constraints still in force

No merge, deploy, release / upload, production migration, live-data change, QR token rotation; SBI UPI out of scope and
disabled; no force-push; commits and pushes only with authorization. Never print database credentials. Do not install
over the RESTORA 1.0.0-rc.5 installation on this PC (`%APPDATA%\Aharos`). About 1 GB free memory: one test group at a
time; full `tsc` / `next build` / `desktop:dist` belong in CI or on a bigger machine.

## Next steps

1. After authorization: commit, push (no force), confirm CI on the new SHA (full suite, PostgreSQL migration +
   drift check + typecheck against the PostgreSQL client, desktop E2E incl. the updated STARTER-001).
2. Build the staging installer from that SHA on a PC with ≥ 8 GB free; record SHA-256.
3. Checklist A–F (F9–F11 added for F1 / F2) on a non-café Windows PC / VM; owner / accountant / chef items; café hardware.
4. Website: choose a public host, approve upload + deploy + Vercel protection change; then rerun the download checks
   against the public URLs.
