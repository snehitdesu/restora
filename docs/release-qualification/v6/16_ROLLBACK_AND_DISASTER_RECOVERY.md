# 16 — Rollback and disaster recovery

## 1. Cloud

| Situation | Procedure |
|---|---|
| Release fails **before** migrations (analysis or build) | Nothing to do: Antideploy keeps the previous version serving |
| Container fails to start **after** the platform migrated to 41 | Roll back to `264e7bfe` (`872fefe`). It is untested on a 41-migration database: the changes are additive, but verify `/api/health/ready`. If it refuses, forward-fix: deploy the RC tag with the missing variables (INF-01) |
| Bad behaviour **after** users signed in on RC.6+ | **Forward-fix only.** AUTH-06 scrypt hashes cause a 401 on `872fefe`. Do not roll back below RC.6 once anyone has signed in |
| Migration failure | Leave production on the last good migration. Diagnose on the rehearsal copy. Never restore a scratch database over production |
| Data loss or corruption | Restore the provider backup into a **new** database → verify counts and `migrate status` → repoint `DATABASE_URL` (approval) → keep the old one read-only for forensics |
| DNS / routing | The `antideploy.app` subdomain is provider-managed. No custom domain exists yet, so there is nothing to revert |

## 2. Desktop

1. Stop distribution: revert the release manifest commit, so the download serves the previous version. The RC.5 file
   is still in the bucket.
2. Preserve data. The installer never deletes `%APPDATA%\Aharos` (`deleteAppDataOnUninstall: false`), and the app takes
   a pre-migration backup.
3. Revert to a supported version. An older build **refuses** newer data (downgrade guard). To go back, restore the
   pre-migration backup with the older build, accepting the loss of transactions made since. This is an owner decision
   per restaurant.
4. Verify `integrity_check` = ok, `foreign_key_check` = 0, counts and owner sign-in.

## 3. GitHub

| Situation | Procedure |
|---|---|
| Lost access to `restorsmain` | The second organization owner restores access; account recovery codes are stored offline (05 §6) |
| Bad transfer | Transfer back (needs acceptance). Never create a repository at the old path |
| CI broken | Revert the workflow PR. Releases keep their attached artifacts (C-2) |
| Release artifacts lost | GitHub Release assets plus the provider bucket plus the SHA256SUMS in the release record. Rebuild from the tag in CI; the hash will differ, so document it |
| Leaked secret | Revoke it at the issuer first, then replace the environment secret, then rotate the dependent credentials |
