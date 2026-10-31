# RISK_REGISTER

| ID | Risk | Likelihood | Impact | Mitigation in code / process | Residual |
|---|---|---|---|---|---|
| R-01 | Stolen SQLite file → offline PIN brute force | Medium on a stolen till PC | Staff impersonation at that restaurant | bcrypt cost 10, user-bound hash, DPAPI desktop dir, encrypted backups, terminal binding, online lockout | Short PIN space remains |
| R-02 | Stolen enrolled browser cookie | Medium (lost till) | Anyone can open the lock screen for that outlet | Revoke terminal (ends PIN sessions); 365-day TTL; enrol only restaurant-owned devices | Until revoke, it *is* a till |
| R-03 | Clock skew | Medium on unmanaged PCs | Early lockout / late expiry | Absolute session expiry revokes; Windows time sync in ops checklist | PIN approval expiry not durable across rollback (BUG-03) |
| R-04 | PIN vs hosted split-brain | Certain if both editions used | PIN set on one DB does not exist on the other | Document; set PINs on the machine the shift uses | Until a sync path exists |
| R-05 | `/api/auth` open at the edge | Certain (by design) | A new handler under `/api/auth` that forgets to authenticate is reachable | `tests/api/route-perimeter.test.ts` 401-sweeps session-required auth handlers; closed public-route allow-list | Discipline |
| R-06 | Merging this branch over RC.5 | Process | Destroys Prashanth's qualification evidence | Do not merge / rebase / force-push without authorization | Human |
| R-07 | Claiming SBI UPI live | Process | False commercial claim | Adapter fails closed; B-01 | — |
| R-08 | Weak CSP `script-src 'unsafe-inline'` | Certain | XSS containment weaker | React escaping; nonce CSP deferred (D-09) | XSS still a class |
| R-09 | SQLite single writer under kitchen poll load | Known, previously fixed | 503 on SQLITE_BUSY | queued writes, 5 s busy timeout, activity-write throttle | Load test not re-run (B-08) |
| R-10 | Zod 3 issue-accumulation DoS (GHSA-mrhx-c7xc-m3w5) | Low unauthenticated; low–medium with a stolen/valid session | Node process memory | Guest body 32 KB; staff body 1 MB; `assertJsonBounds` before Zod (array ≤ 2000, depth ≤ 32, nodes ≤ 50,000) on staff, guest, auth, login, and webhook parsers; array `.max()`; Zod 4 migration planned | Zod 3 is still unpatched. A body under the caps with arrays inside the structural limits can still make Zod allocate issues. **Not release-blocking** for guest/auth/pay. Owner: security. |
| R-11 | Transitive override drift (postcss 8.5.32, deepmerge-ts 8.0.2) | Low | Next CSS build or Prisma config load breaks after a future bump | Overrides pinned; Next #97336 wants this postcss; Prisma #30189 uses this deepmerge-ts; `prisma -v` and `next --version` verified this pass | Drop overrides when Next 15.5 / Prisma 6 ship the pins themselves |
