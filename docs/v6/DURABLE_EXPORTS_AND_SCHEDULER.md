# Durable exports and the external scheduler (V6 increment 14)

| | |
|---|---|
| Status | Code IMPLEMENTED 2026-11-14 (S3-compatible storage, configuration, tests with a storage double). **Activation BLOCKED** on Owner / hosting items: a private bucket with keys, and an external scheduler. Nothing is provisioned by engineering |
| Security | SEC-V6-06: private bucket, no public URLs, download only through the authorized route (permission, tenant, audit, expiry), no PII in object keys |

## 1. What existed before V6

`services/exportJobs.ts` already gives exports a durable *lifecycle*: a persisted `ExportJob` row (PENDING → RUNNING →
SUCCESS / FAILED → EXPIRED), a conditional-update claim so two runners never run one job, crash recovery at start-up
(stale RUNNING → FAILED, never re-run; PENDING re-queued), retention (`EXPORT_RETENTION_HOURS`, then the file is deleted
and the job EXPIRED), and an authorized, audited download. The *file* was written to a local directory
(`EXPORT_DIR`, default the OS temp folder): durable on the desktop, **not** on a hosted server whose disk is replaced on
each deploy (finding B-15).

## 2. What V6 adds

- `services/exportStorageS3.ts`: `S3ExportStorage` implements the same `ExportStorage` interface on any
  S3-compatible bucket (AWS S3, Cloudflare R2, MinIO, Backblaze B2, Wasabi), using `fetch` and AWS Signature
  Version 4. No SDK and no new package. Path-style URLs; keys are validated (`<orgId>/<jobId>.csv` only).
- `s3StorageFromEnv()`: S3 is used only when `EXPORT_STORAGE=s3` **and** all of `EXPORT_S3_ENDPOINT`,
  `EXPORT_S3_BUCKET`, `EXPORT_S3_REGION`, `EXPORT_S3_ACCESS_KEY_ID`, `EXPORT_S3_SECRET_ACCESS_KEY` are set; a
  half-configured bucket refuses to start rather than silently falling back to ephemeral storage.
- The runner, download, retention purge and recovery use the configured storage (`defaultExportStorage()`).
- Tests (`tests/integrations/export-storage-s3.test.ts`): AWS's published SigV4 example reproduced; round-trip, signing
  scope, payload hash, idempotent delete, status-only errors (never the secret), unsafe keys refused, configuration.

## 3. External scheduler (design; activation is a hosting item)

Hosted RESTORA has two authenticated endpoints (`Authorization: Bearer <CRON_SECRET>`, GET or POST, no body, counts
only in the answer):

| Endpoint | Work | Suggested schedule |
|---|---|---|
| `/api/cron/payments` | Re-check pending online payments (bounded, claimed per payment, safe to overlap) | every 1–2 minutes |
| `/api/cron/worker` | Maintenance: stale export jobs → FAILED, retention purge, alerts, digests | every 15 minutes (at least daily) |

Any scheduler that can send an HTTPS request with a header works (the hosting platform's cron, an uptime monitor with
custom headers, a small always-on machine). Requirements: the secret stays in the scheduler's secret store; a non-2xx
answer alerts someone; overlapping calls are harmless by design (claims). RESTORA Desktop does not need it: its
in-process worker runs the same jobs.

## 4. Owner / hosting actions (BLOCKED until done)

1. Create a **private** bucket (any S3-compatible provider) and an access key limited to that bucket
   (`PutObject`, `GetObject`, `DeleteObject`).
2. Set the five `EXPORT_S3_*` variables and `EXPORT_STORAGE=s3` on the hosted environment (never in a repository).
3. Configure the scheduler for the two endpoints with `CRON_SECRET`.
4. Verify: request an export, redeploy, download it (survives), wait past retention, see it expire.

Until then, hosted exports remain non-durable across deploys (B-15 open), and the matrix row stays BLOCKED.
