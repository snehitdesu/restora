# 07 — RESTORA cloud architecture (as implemented at `4e181ea`)

Read from code, not from older documents. Paths are relative to the repository root.

## Components

| Component | Implementation |
|---|---|
| Desktop shell | Electron 44.5.1 (`desktop/main/main.ts`). Single instance. Fuses: no run-as-node, no `NODE_OPTIONS`, no inspect, asar-only with embedded integrity, cookie encryption |
| Local server | Next.js 15.5.28 standalone, started by the shell on `127.0.0.1:<port>` (37310 seen). Runs from plain files in `resources/server` because the Prisma engine cannot load from asar |
| Local database | SQLite through Prisma, WAL journal; 51 migrations applied by `desktop/runtime/migrator.ts` at start, with a pre-migration backup |
| Desktop secrets | Per-install `AUTH_SECRET` protected by Windows DPAPI (`safeStorage`) in `config.json` |
| Hosted app | The same Next.js codebase on PostgreSQL: `Dockerfile` → `scripts/hosted-migrate.mjs` (`migrate deploy` only, environment guard) → `next start` |
| Cloud database | PostgreSQL 41 migrations (production: Neon PG 17 behind Antideploy; staging: Railway PG) |
| Authentication | Own opaque session tokens (SHA-256 at rest), bcrypt → scrypt (AUTH-06), PIN terminals, step-up, recovery codes, Owner recovery key. Cloud devices use bearer device credentials (`src/server/sync/device.ts`, AUTH-01 scope) |
| Rate limiting | `RATE_LIMIT_STORE=database` **required** on any hosted / PostgreSQL production server (AUTH-03); fails closed with 503 |
| Background work | In-process maintenance worker (30 s). `/api/cron/worker` and `/api/cron/payments` with `CRON_SECRET`. `vercel.json` schedules the worker daily on Vercel only. **No scheduler is configured on Antideploy or Railway** (14: durable exports blocked on a scheduler) |
| Printing | Desktop print agent (`desktop/main/printAgent.ts`) with a per-launch token; WINDOWS / USB transports |
| Health | `/api/health`, `/api/health/live`, `/api/health/ready` (database plus migrations), `/api/health/metrics` |

## Local mode

- **Runs locally:** the whole application: POS, KDS, inventory, procurement, reservations, reports and back office. It
  needs no internet.
- **During an internet outage:** local mode is unaffected. Only optional integrations fail: e-mail, WhatsApp, Sheets
  and payment providers.
- **Backups:** automatic every 4 h, plus on shutdown and before migration or restore. Each is a verified SQLite copy with
  a JSON manifest (SHA-256, migrations, integrity).
- **Restore:** from the app (Owner). It takes a pre-restore backup and restarts the server; a new sign-in is required
  afterwards (OBS-03).
- **Recovery:**
  - crash: WAL plus relaunch (shown for an idle kill only, R-6);
  - downgrade guard: an older build refuses newer data (`auth06-downgrade-guard`).

## Cloud mode (desktop as a thin client)

- First-run mode choice (`desktop/main/cloudMode.ts`). In cloud mode the shell loads a validated HTTPS origin
  (`validateCloudOrigin`) and **keeps no local database**.
- An outage means the cloud restaurant is unusable from the desktop. The offline page reconnects by itself. There is
  no offline queue in this mode.
- Hosted app: one Next.js process per instance (Railway `numReplicas: 1`). Rate limits are shared through PostgreSQL.
- **Not present:** application-level monitoring or alerting beyond logs and `/api/health/metrics` (15), and horizontal
  scaling tests.

## Hybrid (local restaurant linked to a cloud organization)

`src/server/sync/*`: `runner.ts`, `link.ts`, `mirror.ts`, `cloudFeed.ts`, `cloudClient.ts`, `scheduler.ts`. This is
a **narrow** sync: guest and online orders created in the cloud are mirrored into the desktop.

| Concern | Implementation |
|---|---|
| Direction | Cloud → desktop order feed (pull, cursor), and desktop → cloud **staff actions on mirrored orders** (outbox) |
| Idempotency | Each outbox action has a stable operation id; the cloud applies it once (APPLIED / ALREADY / SUPERSEDED) |
| Conflicts | CONFLICT is kept visible for a person and never overwritten silently |
| Retry / offline | A network failure never throws. The link shows OFFLINE plus staleness and the next cycle retries. A 401 gives AUTH_REQUIRED and stops calls |
| Concurrency | Single flight per organization |
| Data ownership | Local sales, invoices, stock and finance stay **local only**. **Two-way sync (Sync V2) is not built**: it is blocked on the per-device invoice and KOT numbering decision (tax reviewer) |

## Compatibility rules

1. Desktop RC.6 local mode has no dependency on the cloud version.
2. Cloud mode and the hybrid link require the cloud's API to accept the RC.6 device credential scope (AUTH-01, on the
   RC.6 line). **The cloud must be upgraded to RC.6 or later before RC.6 desktops are linked or put in cloud mode.**
   Production runs `872fefe`, which predates AUTH-01.
3. **AUTH-06:** once RC.6 hosted users have signed in, their passwords are scrypt. A cloud rollback to `872fefe` gives
   those users a 401. The cloud rollback is therefore **forward-fix only** after first sign-in (16).
