# RESTORA security release audit

| | |
|---|---|
| Date | 2026-11-16 |
| Code | `engineering/mega` @ `0e847bc` + uncommitted AUTH-03..08 + AUTH-06 rollback guard |
| Auditor | Engineering session (Claude). **This is not an independent penetration test** and must not be presented as one (V6 SEC-05 stays BLOCKED until an independent party tests) |
| Method | Static review of current code by vulnerability class (fresh searches in this session), existing automated suites re-run on the final tree (`docs/qa/FINAL_REGRESSION_REPORT.md`), prior reports read for context |
| Prior reports (not repeated) | `AUTHENTICATION_SECURITY_AUDIT.md`, `AUTHENTICATION_THREAT_MODEL.md`, `docs/engineering-master/SECURITY_FINDINGS.md`, `docs/security.md`, `docs/production-hardening/security-parity.md` |

## 1. Verdict

**No open confirmed vulnerability in the code.** One confirmed release-blocking defect (AUTH-06 rollback lockout, D4) was
fixed in this session. The remaining items are deployment configuration that is not yet verified, plus theoretical
risks. Security sign-off for production still needs: hosted configuration verified (D1, D2), PostgreSQL-level runs, the
packaged-desktop Host check (D3) and an independent test.

## 2. Confirmed findings

| ID | Finding | Severity | Status |
|---|---|---|---|
| D4 | Rollback below AUTH-06 locks out every account whose hash was upgraded or set on the new build | High (on rollback) | **Fixed**: marker migration makes older desktop builds refuse the DB; readiness refuses newer DBs from this build on; forward-only policy (`AUTH06_ROLLBACK_COMPATIBILITY.md`) |
| D1 | Antideploy environment lacks `RATE_LIMIT_STORE=database`; the AUTH-03 build refuses to start there without it | High (availability at next deploy) | **Open: Owner action** (config only) |

## 3. By class (fresh review this session)

| Class | Result | Evidence |
|---|---|---|
| Authentication | PASS at L2 | AUTH-01..08 (`docs/v6/AUTHENTICATION_SECURITY_ACCEPTANCE_MATRIX.md`); suites re-run |
| Authorization / RBAC | PASS at L2 | `tests/api/route-authz-sweep`, `route-perimeter`, `cashier-least-privilege`, `auth/auth-matrix`, `auth/stage-a-rbac`. Every API route goes through `server/api/router.ts` with a declared role set |
| Tenant isolation | PASS at L2; L3 (PostgreSQL) NOT RUN this tree | `tests/security/cross-tenant`, `tenant-scope-static`, `domain/org-isolation`. RLS design in `docs/postgres-rls.md` |
| Session management | PASS at L2 | Hashed tokens (SHA-256), rotation at sign-in, idle + absolute expiry, revocation (`auth/session-security`, `auth/session-credential-security`) |
| CSRF / Origin | PASS at L2 | `originPolicy.ts`: Origin required for browser state changes, `null` / malformed refused, Referer ignored; `tests/api/origin-policy`, `same-origin`. SameSite=Lax cookies |
| XSS | No sink found | `dangerouslySetInnerHTML`: 0 uses in `src/`. React escaping. CSP present, but `script-src` includes `'unsafe-inline'` (Next.js inline runtime). **Accepted risk**, documented in `securityHeaders.mjs` |
| SQL injection | No sink found | All `$queryRawUnsafe` / `$executeRawUnsafe` with interpolation in `src/` interpolate only constant identifiers (`server/db/appendOnly.ts`); other queries are Prisma-parameterized |
| Command injection | No sink in the server | No `child_process` import in `src/`. Desktop main-process spawns only fixed binaries (`desktop/`) |
| Path traversal | No user-controlled path join found | No `path.join/resolve` of request input in `src/`; export files are addressed by job id |
| SSRF | Guarded | Outbound HTTP goes through `src/integrations/http.ts` with private-address / port checks; printers (`integrations/printer`) restrict ports, loopback only with `PRINTER_ALLOW_LOOPBACK`; `ALERT_WEBHOOK_URL` / `PUBLIC_BASE_URL` must be https in production (`env.ts`) |
| Open redirect | Guarded + tested | `safeNext` (`app/login/LoginForm.tsx`), including the `/\` bypass (`tests/ui/components.test.tsx:381`) |
| Rate limiting | PASS at L2; L3 NOT RUN | `tests/api/rate-limit-store*.test.ts` (40-way concurrency exact count; fail closed; 429 + Retry-After) |
| Request validation | Zod schemas at the router; body caps 1 MB (staff API) / 32 KB (guest API); passwords capped at 256 bytes before hashing | `router.ts:102`, `guestRouter.ts:32`, `constants/password.ts` |
| File uploads | Bounded | CSV import: 2 MB, 5,000 rows, 40 columns, 500 chars/cell (`domain/csv.ts`); QR images 15 MB, decoded client-side |
| Sensitive data exposure / error leakage | PASS (targeted) | Generic client errors (`respond.ts`); 503 for store failure without detail; readiness shows coarse states only; `log.ts` scrubbing; tests assert no secret / URL / token in logs (`ops/infrastructure`, `api/rate-limit-store`, `auth/sign-in-hardening`). No repository-wide log scan exists |
| Secret management | PASS (config) | Production refuses placeholder / short `AUTH_SECRET`, mock providers, dev webhook secrets (`env.ts`); integration secrets AES-256-GCM; desktop secrets in the OS key store |
| Security headers | PASS | CSP (`frame-ancestors 'none'`), HSTS (production), nosniff, `X-Frame-Options: DENY`, Referrer-Policy, Permissions-Policy, COOP/CORP; `poweredByHeader: false`; API `Cache-Control: no-store` (`next.config.mjs`, `server/config/securityHeaders.mjs`) |
| CORS | No CORS headers emitted → browsers block cross-origin reads; state changes also need same Origin | — |
| Cookies | Code PASS; browser NOT RUN | `HttpOnly`, `SameSite=Lax`, `Secure` whenever `NODE_ENV=production` (also on desktop `http://localhost`, which Chromium treats as a secure context; plain-http sign-in on a LAN address is refused with a message by `insecureOriginProblem`), `Path=/` (`auth/cookies.ts:35-38`); route-level test in `auth/session-credential-security`. **Browser-level qualification NOT RUN** (needs a production build) |
| Dependency vulnerabilities | See `docs/qa/FINAL_REGRESSION_REPORT.md` §5 (`npm audit`) | — |

## 4. Business authorization (server/API layer)

Covered by automated server-side tests, not UI checks:

| Must not be possible | Evidence |
|---|---|
| Read / write another restaurant's records | `security/cross-tenant`, `security/tenant-scope-static` (static sweep: every Prisma query in a tenant model is scoped), `domain/org-isolation`, `domain/webhook-tenant` |
| Act outside the role | `api/route-authz-sweep` (every route × role), `api/cashier-least-privilege`, `auth/stage-a-rbac` |
| Bypass Owner-only operations | `auth/auth-matrix`, step-up (`auth/session-security`, `auth/reauth-client`), `auth/backup-owner` |
| Change financial / inventory records without authorization | `domain/payment-balance`, `domain/idempotency-refunds`, append-only `AuditLog` / `InventoryLedger` triggers (`db/append-only`) |
| Touch another user's sessions or device credentials | `auth/multi-device`, `api/device-credential-scope`, `auth/device-revocation` |
| Reach protected admin APIs | `api/route-perimeter` (every route file must go through the router) |

L3 (the same on PostgreSQL) is in CI's `postgres` job (security subset + full suite). It has **not been run on this tree**.

## 5. Desktop security

| Check | Status |
|---|---|
| Host allowlist (421) + DNS-rebinding refusal | Unit / route PASS (`api/origin-policy`, `api/same-origin`); **packaged NOT RUN** (D3: edge-runtime env access unverified) |
| Server binds loopback only | Code: `AharosServer` on loopback (`desktop/main/main.ts:529` "ready on loopback"); external-reachability probe NOT RUN on a packaged build |
| Secrets | Install secret and device credential in OS key store (`AHAROS_SECURE_STORAGE`), `AUTH_SECRET` generated per install |
| Local DB | File in `%APPDATA%\Aharos`, user-profile ACLs; not encrypted at rest (accepted: OS account is the boundary) |
| IPC | `desktop/` preload exposes a narrow API; Electron fuses flipped (`electron-builder.yml`); `tests/desktop/shell-policy` |
| Local rate limits | `RATE_LIMIT_STORE=memory` (single process, correct for desktop) |

## 6. Theoretical risks and unverified assumptions (not confirmed vulnerabilities)

| # | Item | Assessment |
|---|---|---|
| T1 | ~~Rate-limit keys are unsalted `sha256(subject)`; an IPv4 key can be reversed by enumerating 2^32 addresses~~ | **Resolved in code 2026-11-16 (uncommitted):** `rateLimitKey` = `policy:HMAC-SHA256("restora-rate-limit-v1:"+AUTH_SECRET, policy‖subject)`. Rotation / upgrade starts fresh counters once (windows ≤ 1 h); during a rolling deploy old and new instances count separately (≤ 2× limit for the overlap). Desktop (memory store) unaffected. Test: `tests/api/rate-limit-key.test.ts` (6) |
| T2 | Routers read the whole body before the 1 MB / 32 KB check | Low: platform / proxy body limits apply first; no unbounded parse |
| T3 | CSP `'unsafe-inline'` scripts | Accepted; no HTML injection sink found |
| T4 | `TRUSTED_PROXY_HOPS` wrong on Antideploy → shared IP budget (too low) or spoofable IP (too high) | Unverified (D2). Per-email limits unaffected |
| T5 | Packaged desktop 421 layer may be inert if the edge runtime lacks `AHAROS_DESKTOP` | Unverified (D3); Node-side `assertSameOrigin` still blocks state changes |
| T6 | Staff PINs remain bcrypt | Accepted (lockout is the control); see `AUTHENTICATION_SECURITY_AUDIT.md` §10 |
| T7 | AUTH-04 audit-insert timing difference | Accepted residual |

## 7. Required before production

1. Owner: `RATE_LIMIT_STORE=database` on Antideploy (D1); a proxy-chain fact for `TRUSTED_PROXY_HOPS` (D2); `PUBLIC_BASE_URL`.
2. CI run on this tree (PostgreSQL security subset + full suite).
3. Packaged-desktop Host probe (D3) on the Windows qualification machine.
4. Independent penetration test (SEC-05): an external party; scope = hosted app + desktop loopback API.
