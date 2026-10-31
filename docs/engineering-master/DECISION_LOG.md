# DECISION_LOG

Decisions taken in this pass. Alternatives rejected. `D-01…D-03` reserved for earlier notes not reopened here.

| ID | Decision | Why | Rejected |
|---|---|---|---|
| D-04 | Do not add `fast-check` this pass | "No unnecessary dependencies"; money math already has boundary sweeps | Property-based tests as a P2 gap (01-09) |
| D-05 | Service charge is not a separate line | Existing model is order + line discounts; do not invent a charge type to tick a box | Modelling service charge as a fee line |
| D-08 | LAN "terminal mode" stays Planned | Needs TLS on LAN and `trustHostHeader`; not a drive-by | Shipping LAN multi-till in this pass |
| D-09 | Nonce CSP deferred | Next.js hydration still needs `'unsafe-inline'` without a nonce pipeline on every route | Pretending XSS is closed |
| D-10 | No customer-erasure / whole-tenant export workflow this pass | Privacy requests stay manual (`docs/data-retention.md`) | Building GDPR erasure in this pass |
| D-11 | MFA stays post-V1 | `security.md`; till PIN is **not** MFA | Shipping TOTP now |
| D-12 | PIN in-place approval scope is only `order.discount` | Refunds / voids / settings stay password step-up (`REAUTH_SCOPES`). A PIN must never satisfy those. | PIN-approving refunds |
| D-13 | Terminal cookie, not a user session, is the till credential | A PIN alone never signs in from an un-enrolled browser | "PIN on any device" |
| D-14 | Hash is bcrypt(`userId:pin`), not a global pepper file | Binding to the user id stops hash sharing; no new secret to rotate | HMAC pepper in env (another secret to lose) |
| D-15 | Enrol from the device itself | The raw terminal token is set as httpOnly cookie once; never displayed | Copy-paste enrolment codes |
| D-16 | Switch revokes the previous session | Two people must not share one session row | Soft "current user" flag on one session |
| D-17 | Absolute session expiry now **revokes** on first observation | A backwards clock must not revive `expiresAt` in the past (`clock-skew.test.ts`) | Leaving expired-but-unrevoked rows |
| D-18 | PIN records are not Cloud Sync'd | Out of scope; document the split-brain | Pretending a hosted PIN works on the desktop |
| D-19 | Weak PINs refused (runs, repeats, 1234, palindromes) | Short PIN space; refuse the obvious | Accepting any 4 digits |
| D-20 | SQLite migration is additive `ALTER TABLE` + new tables, not a Session rebuild | Precedent `20261004120000_session_security`; `migrate diff` wanted a rebuild | Applying the generated rebuild script |
| D-21 | Subscription / renewal not built | No billing provider authorized | Fake checkout |
| D-22 | Discount UI 401 on a wrong manager PIN shows the server's message | `describeError` maps 401 to "session ended", which is wrong here | Treating a wrong PIN as a dead cashier session |
| D-23 | `/lock` is a public page | After Lock, there is no session; the terminal cookie is the credential. Not in `PROTECTED_PAGES`. | Redirecting `/lock` to `/login` |
| D-24 | No product telemetry | Privacy; existing guest feedback loop is enough | Shipping analytics beacons |
| D-25 | Override nested `postcss` to 8.5.32; stay on Next 15.5.28 | Next 15.5.28 still vendors 8.4.31; PR #97336 (postcss 8.5.23 on `next-15-5`) is not released; `audit fix --force` would install Next 16.4.3 | Next 16; waiting for an unpublished 15.5.29; leaving 8.4.31 |
| D-26 | Override `deepmerge-ts` to 8.0.2 under Prisma 6.19.3 | Same bump Prisma took for 7.x `@prisma/config` (#30189); CLI/config-file path only; Prisma 6 has no in-major patch | Prisma 7; leaving 7.1.5 because lockfile marks `prisma` `dev: false` |
| D-27 | Do not upgrade Zod 3.25.76 → 4.x | No 3.x patch for GHSA-mrhx-c7xc-m3w5; Zod 4 is breaking. Body caps + array `.max()` are the stay-on-3 mitigations. Plan: `ZOD4_MIGRATION.md` | `npm audit fix --force` / silent Zod 4 |
| D-28 | Coders' Cafe scope (owner, 31 Oct 2026): single-PC RESTORA Desktop, every order taken by the cashier at the counter, payments cash + staff-verified UPI. Guest QR, customer website, SBI / online payment, Captain / Manager phone apps and LAN / multi-till are deferred; their code is kept, not built or enabled | Owner confirmed the actual ordering workflow | Hosted or hybrid deployment; building a counter-confirm QR mode; LAN terminal mode |
| D-29 | Counter UPI needs an explicit "seen in the café's merchant app" confirmation in the payment dialog, tied to the exact amount and bill state (any change asks again). UI only: no schema, API or payment-state change; the server still records counter UPI as staff-attested | Owner rule: staff verify UPI in the merchant app before recording it. RESTORA cannot see that app, so the step is made deliberate rather than one click | A UTR / reference field (schema + API change, not requested); leaving the rule to training alone |
| D-30 | A separate kitchen screen is not offered for this handover. Kitchen tickets go by KOT printer or counter hand-over; the hardware acceptance step that assumed a second monitor / device is withdrawn | Desktop is single-instance, single-window, loopback-only (`desktop/main/main.ts`) | Promising a second-monitor KDS without a supported way to open it |
| D-31 | Test files that run the unscoped worker tick (`scheduled-jobs`, `payment-recovery`, `ops-alerts`, `desktop-edition-background`, `ops/infrastructure`) each run against their own fresh SQLite database, built with the committed migrations through the existing `prepareSqliteTestDb` and named `prisma/test-<worker pid>.db` so the run's stale sweep covers it (`tests/support/ownDatabase.ts`, called from `vi.hoisted` before the Prisma client exists). Against PostgreSQL it does nothing | The tick is meant to cover every tenant, so its cost in a shared database is a property of the test layout, not a product fault (BUG-07, E-31). The existing infrastructure made real isolation cheap (one `migrate deploy` per such file), and it keeps real replenishment, assertions and timeouts | An optional outlet/organization scope on `runWorkerTick` (a product API change the product does not need: production must tick every tenant); deactivating other files' records; mocking replenishment; raising timeouts |
