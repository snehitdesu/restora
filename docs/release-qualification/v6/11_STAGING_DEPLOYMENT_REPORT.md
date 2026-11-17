# 11 — Staging deployment report

**Status: NO STAGING DEPLOYMENT OF V6 RC.6/RC.7 HAS BEEN PERFORMED.** This document records the existing staging and
the plan.

## Existing staging (from the 2026-11-14 record; not re-read live today)

| Item | Value |
|---|---|
| Provider / project | Railway `RESTORA` (362ed249-…), environment `staging` (the only environment) |
| Service / URL | `restora-app`, `https://restora-app-staging.up.railway.app` |
| Database | `restora-staging-db` (Railway PostgreSQL, no public TCP proxy) |
| Deployed | `561f2f6` by `git archive` + `railway up` (deployment `205d86da`), smoke 17/17 |
| Source link | None: the Railway GitHub App is not installed |
| Config | Dockerfile path, healthcheck and restart set on the **service** (new services ignore `railway.json`); watchPatterns empty |

## Plan for RC.7 on staging (each step needs approval A-12)

1. Confirm `RESTORA_DEPLOYMENT_ENVIRONMENT` / `RESTORA_DATABASE_ENVIRONMENT=staging` and `PRODUCTION_DATABASE_HOST`
   (the Neon host label) on the Railway service, so the guard refuses production.
2. Deploy the RC.7 tag by `git archive <tag>` + `railway up`, or via the GitHub App after the transfer (06 C-4).
3. Read the build log for the `stage-source:` line.
4. Verify:
   - `/api/health/ready` (database plus 41 migrations);
   - `deploy/railway/smoke.mjs`;
   - sign-in;
   - device-credential scope (AUTH-01) against a packaged RC.7 in cloud mode;
   - the hybrid order mirror with a synthetic desktop.
5. Backup: confirm Railway PostgreSQL backups for the service, then restore one into a scratch database.
6. Record results in this file.

## Verification results

None yet.
