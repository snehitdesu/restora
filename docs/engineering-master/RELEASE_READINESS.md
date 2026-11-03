# RELEASE_READINESS

## Gate

| Question | Answer |
|---|---|
| Merge to main? | **No.** Not authorized. |
| Deploy / publish? | **No.** |
| RC.5 qualification? | **Prashanth.** Do not interfere. |
| This branch shippable as a restaurant release? | **NO-GO.** |

## Conditional engineering GO

Safe to keep building on `engineering/mega`:

- Typecheck clean after WS07 and after the security overrides.
- WS07 server + UI tests green on SQLite / jsdom.
- Baseline money/stock/auth suites that were re-run stayed green.
- Production-tree audit 6 → 1 (Zod 3 residual, not force-fixed). PostCSS and Prisma `deepmerge-ts` patched in-major and load-checked (E-15). JSON is bounded before Zod.
- E-08 and E-10 unit suites green. Headed unenrolled `/lock` rendered (E-16). Enrolled till and packaged desktop were not.
- Migrations additive; PG file present but unused. Readiness expects `20261102100000_staff_pin_terminals`.

## Must be true before anyone calls this a release

1. Remaining evidence runs recorded in TEST_EVIDENCE.
2. PG migrate deploy on a disposable cluster, then a subset of staff-pin + payment tests.
3. Headed smoke of `/lock` and discount approval.
4. Owner authorization to merge, and a plan that does not clobber RC.5.
5. No claim of live UPI, MFA, or hardware verification.

## Status after Stage A6 (2026-11-04)

Still **NO-GO**. See `RELEASE_QUALIFICATION_A7.md`. The PostgreSQL CI result for `4a74388` is unknown (it needs a manual
`workflow_dispatch`), and human desktop sign-off is pending.

## Sign-off

Engineering pass author: Cursor agent on `engineering/mega`, 2026-10-30.  
Release sign-off: **not given**.
