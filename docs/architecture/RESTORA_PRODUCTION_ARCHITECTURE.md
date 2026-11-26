# RESTORA production architecture (desktop + hosted)

| | |
|---|---|
| Date | 2026-11-16 |
| Detailed references | `docs/desktop-architecture.md`, `docs/v6/RESTORA_V6_ARCHITECTURE.md`, `docs/cloud-sync-status.md`, `docs/feature-availability.md`, `src/lib/edition.ts` |

## 1. Two independent deployments of one codebase

| | RESTORA Desktop (Windows) | RESTORA Hosted (Cloud Mode) |
|---|---|---|
| Runtime | Electron main process + Next.js standalone server on **loopback** (`AHAROS_DESKTOP=1`) | Next.js server in a container (Antideploy; Railway staging) behind the platform proxy |
| Database | Local SQLite file in `%APPDATA%\Aharos` | Managed PostgreSQL (Antideploy-provisioned, PG 17) |
| Migrations | `desktop/runtime/migrator.ts` at every start (verified backup first; refuses newer DBs) | `scripts/hosted-migrate.mjs` (`prisma migrate deploy`) before `next start`; readiness refuses a newer DB from this build on |
| Accounts | Local accounts in the local DB | Hosted accounts in the hosted DB |
| Rate limits | In-process (`memory`) | Shared in PostgreSQL (`database`, mandatory) |
| Secrets | OS key store, per-install `AUTH_SECRET` | Host secret store (`env.ts` validation) |
| Backups | Automatic verified local backups + optional second drive | Tooling only (`pg-backup`), schedule not configured |
| Network exposure | Loopback only; Host allowlist (421) + Origin checks | Public https; Origin + forwarded-host trust (`TRUSTED_PROXY_HOPS`) |

**The two do not share data.** An installed desktop and the hosted restaurant are separate restaurants with
separate accounts and databases.

## 2. Feature availability

| Feature | Desktop | Hosted |
|---|---|---|
| POS, KOT/KDS, tables, reservations, billing (split, tenders), inventory, recipes, procurement / RFQ, reports, exports, staff, PIN terminals, Owner recovery | Yes | Yes |
| Printing to local USB / network printers | Yes (print agent) | Network printers reachable from the server only |
| Guest QR ordering | **Deferred** (edition flag) | Built; **not launchable** (needs an active online payment provider; SBI UPI not implemented) |
| Online payment gateways | Built, off by default | Razorpay per restaurant (each restaurant's own account); live only with `RESTORA_LIVE_PAYMENTS` on approved production; SBI UPI not implemented |
| Aggregators (Zomato / Swiggy) | Deferred | Mock adapters only |
| Growth / campaigns, phone apps | Deferred | Built (growth); availability per `feature-availability.md` |
| **Cloud Sync** | **Off.** Built code: one-way mirror of *online orders* from hosted to a linked desktop, plus three staff actions back. Disabled in the desktop edition | Hosted side of the same, unused |
| Full offline two-way synchronization | **Not built** | **Not built** |
| Multi-outlet / multi-restaurant operations | Out of scope for this release | Out of scope for this release |

**Must not be claimed:** that Cloud Mode synchronizes with an offline desktop, that the desktop shows hosted data, or
that any payment gateway confirms online payments in this release.

## 3. Boundaries and failure behaviour

| Concern | Desktop | Hosted |
|---|---|---|
| Internet loss | Unaffected (local) | Unavailable to clients; no offline mode in the browser |
| DB unavailable | App will not start (migrator) / server errors | Readiness 503; rate limits fail closed (503); no in-memory fallback |
| Restart | Migrator + backup schedule resume; interrupted print / outbox work recovered, never auto-resent twice | Graceful drain on SIGTERM; outbox recovery |
| Version skew | Older build refuses a newer DB | Newer build migrates forward; older build (this one onward) reports not-ready on a newer DB |
| Auth boundary | Session cookies on `localhost`; device credentials only on `device: true` routes | Session cookies on the public origin; device credentials (sync) revocable, never for step-up |
| Configuration separation | Desktop env set by the main process (`main.ts:500-506`) | Host env validated by `env.ts`; staging ≠ production DB enforced on Vercel/Railway (`databaseIsolationProblems`), **not** on Antideploy (no platform variable). Antideploy isolation is procedural |

## 4. Architectural risks carried into the release

| Risk | Mitigation status |
|---|---|
| Antideploy is detected only as "PostgreSQL production" (no platform variable), so staging/production DB isolation is not enforced by code there | Procedural (separate apps, separate DBs). Optional fix: an explicit `RESTORA_DATABASE_ENVIRONMENT` check for any PostgreSQL production server |
| One live Antideploy app slot (Free plan): staging must live elsewhere (Railway / Neon) | Documented in `docs/handover/final-deployment-manifest-2026-11-14.md` |
| Exports on the container disk are lost on redeploy unless S3 is configured | Warning at start-up; INC-14 activation BLOCKED |
