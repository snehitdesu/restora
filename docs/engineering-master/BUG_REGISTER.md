# BUG_REGISTER

Defects found or confirmed in this pass. No silent "fixed in passing".

| ID | Sev | Summary | Evidence | Status |
|---|---|---|---|---|
| BUG-01 | P2 | Remaining `@default(now())` vs JS `Date.now()` read sites | Clock-source class documented in RC.5; this pass did not finish a full audit of every comparison. Sessions / reauth / PIN lockouts / approval expiry now take an explicit `now` (and absolute session expiry revokes). Other tables may still mix engine stamps with JS clocks. | OPEN — remaining sites not catalogued line-by-line this pass |
| BUG-02 | P3 | Unit conversion lookup is one-way | `PROJECT_STATUS.md`; not reproduced here | OPEN (pre-existing, low) |
| BUG-03 | P2 | Expired PIN approval observation is not durable across a rolled-back transaction | `consumePinApprovalTx` throws on expiry inside the acting `$transaction`, so a backwards clock could present the same unused token again. Sessions **are** durable (BUG-04 fix). Documented in `docs/staff-pin-login.md`. | OPEN (known limit) |
| BUG-04 | P1 | Absolute session expiry did not revoke the row | `validateSession` returned null when `expiresAt <= now` but left `revokedAt` null, so a backwards clock revived the session. **Fixed this pass**: first observation revokes (`tests/auth/clock-skew.test.ts`). | **FIXED** (SQLite verified) |

No money-loss or tenant-isolation defect was reproduced in the suites that actually ran (E-02, E-03, E-04, E-12, E-11).
