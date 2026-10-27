# Four features — remaining verification on a better-equipped PC

The development laptop (8 GB RAM, usually 0.3–0.8 GB free) cannot run the web build, browser E2E, the desktop
build / package / desktop E2E, or the full PostgreSQL regression to completion (see progress.md, Phase 5). This is the
procedure to finish them elsewhere. Record every result (command, totals, exit code, machine) in progress.md.

The branch travels as a Git bundle with a `README-TRANSFER.md` next to it (bundle file name, SHA-256 and the exact
HEAD). This document and that README describe the same steps in the same order; the commands below were checked
against `package.json` scripts, `.github/workflows/ci.yml`, `vitest.config.ts`, `vitest.global-setup.ts`,
`playwright*.config.ts`, `electron-builder.yml` and `desktop/scripts/verify-package.ts`. Commands are PowerShell.
On an Apple Silicon Mac use [verification-procedure-macos.md](verification-procedure-macos.md) instead (zsh; the
Windows-only steps stay pending there).

## Machine

- Windows 11, **16 GB RAM or more** (`next build` peaks near 3 GB; PostgreSQL + vitest ~1.5 GB), Git, Node
  **24.20.0** (the laptop and the RC.4 build used it; CI uses Node 22, also fine), PostgreSQL **16** (Docker
  `postgres:16` or the EDB Windows installer).
- No RESTORA installed, or one whose data you do not care about. Never point any step at a real restaurant's
  `%APPDATA%\Aharos`. A clean VM is best: it also gives the clean-Windows install check.
- No `.env` with a real `DATABASE_URL`. The tests make their own databases; the steps below set `DATABASE_URL` only to
  throwaway values, exactly as CI does.

## 1. Clone from the bundle and install

```powershell
cd <folder holding the bundle>
(Get-FileHash -Algorithm SHA256 .\<bundle>).Hash          # must equal README-TRANSFER.md / SHA256SUMS.txt
git bundle verify .\<bundle>                               # "The bundle records a complete history"
git clone -b feat/four-features .\<bundle> C:\work\restora
cd C:\work\restora
git rev-parse HEAD                                         # must equal the HEAD in README-TRANSFER.md
npm ci
npx playwright install chromium                            # required before any browser or desktop E2E (CI does it)
```

## 2. SQLite: static checks, suite, web build, browser E2E

There is no `.env`, and `prisma/schema.prisma` reads `env("DATABASE_URL")`: `prisma validate`, `prisma generate` and
`next build` fail without it. Set the same throwaway file CI uses for this whole section (the tests and E2E point
their own databases elsewhere):

```powershell
$env:DATABASE_URL = "file:./ci-build.db"
npx prisma validate
npx prisma migrate diff --from-migrations prisma/migrations --to-schema-datamodel prisma/schema.prisma `
  --shadow-database-url "file:./ci-shadow.db" --exit-code   # exit 0, "No difference detected." (exit 2 = drift)
npm run typecheck
npm run lint
npm test                        # laptop baseline: 235 files; 2,828 passed, 11 skipped, 0 failed
npm run e2e                     # = npm run build && playwright test (production build, prisma/e2e.db, one worker)
npm run e2e:investor
npm run e2e:acceptance
Remove-Item Env:DATABASE_URL
```

Must pass in particular: `e2e/split-billing.spec.ts` (SPLIT-001..003), `e2e/reservations.spec.ts` (RES-002..004),
`e2e/guests.spec.ts` (RES-001). Known intermittent: React #418 on the vendor page at 390 px (slow server + slow HTML);
rerun that one spec once (`npx playwright test <spec>`) and record both results, do not hide it.

## 3. PostgreSQL 16 setup

Match CI: role `aharos` / password `aharos`, server time zone **`Asia/Kolkata`** (CI is deliberately non-UTC; raw SQL
must not depend on the session zone, and a UTC server can hide date-range bugs).

```powershell
# Docker
docker run -d --name restora-pg -p 5432:5432 -e POSTGRES_USER=aharos -e POSTGRES_PASSWORD=aharos `
  -e POSTGRES_DB=aharos_ci -e TZ=Asia/Kolkata -e PGTZ=Asia/Kolkata postgres:16
docker exec restora-pg pg_isready -U aharos -d aharos_ci
docker exec restora-pg psql -U aharos -d aharos_ci -Atc "SHOW timezone"     # Asia/Kolkata

# or installed PG 16, as the postgres superuser:
#   psql -U postgres -c "CREATE ROLE aharos LOGIN SUPERUSER CREATEDB PASSWORD 'aharos'"
#   psql -U postgres -c "ALTER SYSTEM SET timezone = 'Asia/Kolkata'"   then restart the service
#   psql -U aharos -d postgres -Atc "SHOW timezone"                     # Asia/Kolkata
```

Every PostgreSQL step needs a **fresh, never-used** database: the global test setup and `db:pg:deploy` only run
`prisma migrate deploy`, nothing is reset, and a reused database gives false results. Create the set CI uses (with an
installed server, `createdb -U aharos <name>` instead of `docker exec restora-pg createdb -U aharos <name>`); for a
rerun, use new names (`..._2`) or drop and recreate them:

```powershell
foreach ($db in "aharos_deploy","aharos_shadow","aharos_security","aharos_test","aharos_e2e") {
  docker exec restora-pg createdb -U aharos $db
}
$PG = "postgresql://aharos:aharos@127.0.0.1:5432"
```

## 4. PostgreSQL: deploy, drift, suites

Same order and commands as the CI `postgres` job. `prisma/postgres/schema.prisma` is git-ignored and generated by
`scripts/pg-schema.mjs` (run by `db:pg:deploy`, `db:pg:schema` and `test:pg`); its datasource reads `DATABASE_URL`, so
the drift commands need it set to a PostgreSQL URL.

```powershell
$env:DATABASE_URL = "$PG/aharos_deploy"
npm run db:pg:deploy            # = pg-schema.mjs + prisma migrate deploy (the production command)
npx prisma migrate status --schema prisma/postgres/schema.prisma
npx prisma migrate diff --from-migrations prisma/postgres/migrations --to-schema-datamodel prisma/postgres/schema.prisma `
  --shadow-database-url "$PG/aharos_shadow" --exit-code     # exit 0 (exit 2 = schema change with no PG migration)
npx prisma migrate diff --from-url "$PG/aharos_deploy" --to-schema-datamodel prisma/postgres/schema.prisma `
  --exit-code                                               # exit 0
npx prisma generate --schema prisma/postgres/schema.prisma
npm run typecheck               # against the PostgreSQL client
Remove-Item Env:DATABASE_URL

$env:TEST_DATABASE_URL = "$PG/aharos_security"
npx vitest run tests/api/security.test.ts tests/api/routes.test.ts tests/auth tests/domain/org-isolation.test.ts `
  tests/domain/payment-balance.test.ts tests/domain/idempotency-refunds.test.ts tests/domain/webhook-tenant.test.ts `
  tests/domain/webhooks-reconciliation.test.ts tests/domain/pos-backend.test.ts `
  tests/domain/reservation-concurrency.test.ts tests/db
$env:TEST_DATABASE_URL = "$PG/aharos_test"
npm run test:pg                 # = pg-schema.mjs + PG prisma generate + vitest run; global setup runs migrate deploy
Remove-Item Env:TEST_DATABASE_URL
```

Laptop reference, shards 1–3 of 4 (the 4th crashed on memory): 577 + 1,007 + 623 passed, 50 + 1 + 20 skipped,
0 failed. This run must complete the whole suite in one go.

Browser E2E on PostgreSQL (CI `web-e2e-postgres`; not `npm run build`, which regenerates the SQLite client first):

```powershell
npm run db:pg:schema; npx prisma generate --schema prisma/postgres/schema.prisma
$env:DATABASE_URL = "$PG/aharos_e2e"; npx next build; Remove-Item Env:DATABASE_URL
$env:E2E_DATABASE_URL = "$PG/aharos_e2e"; npx playwright test; Remove-Item Env:E2E_DATABASE_URL
npx prisma generate             # put the SQLite client back (npm test and npm run build also do this themselves)
```

## 5. Desktop

Order follows the CI `desktop` job. `desktop:verify` checks the **packaged** app in `dist-desktop\win-unpacked`, so it
must run after packaging (before it, it fails because the package folder does not exist).

```powershell
npm run desktop:build           # next standalone payload + secret scan
npm run desktop:e2e             # unpacked build, temporary AHAROS_DATA_DIR (RC.4 reference: 12/12)
npx electron-builder --dir --publish never   # package without rebuilding (`npm run desktop:pack` = build + this)
npm run desktop:verify          # fuses, upgrade, launch attacks, asar integrity (RC.4 reference: 42/42)
$env:AHAROS_DESKTOP_EXE = "dist-desktop\win-unpacked\Aharos.exe"; npm run desktop:e2e; Remove-Item Env:AHAROS_DESKTOP_EXE
```

The last line is the packaged-app E2E (`executableName: Aharos` in `electron-builder.yml`). Neither step touches
`%APPDATA%\Aharos`.

## 6. Upgrade rehearsal on a richer RC.4 database

The laptop rehearsal passed on a copy with 0 bookings and 0 supplier links. Repeat it on a COPY of an RC.4 database
that has reservations and vendor-material links (a demo/test restaurant, never a live one):

```powershell
npx tsx scripts/ops/rc5-upgrade-rehearsal.ts C:\work\rc4-copy\aharos.db C:\work\rehearsal-empty
```

Pass = `rowCountsUnchanged: true`, `integrityAfter: "ok"`, `foreignKeyProblems: 0`, `held90` = bookings,
`noRules` = links, `secondStart.applied: 0`, `backupVerifies.ok: true`, `sourceUnchanged: true`. The script refuses a
source or work dir under `%APPDATA%\Aharos` and a non-empty work dir.

## 7. Hardware (on-site)

Epson USB receipt printer (paper out, cover open, reprint), cash drawer kick on cash payments, the part-payment
acknowledgment slip. Record model, driver, Windows printer name.

## 8. RC.5 — only after every gate above passes AND the version decision is approved

package.json stays `1.0.0-rc.4` until then, and the website release manifest must not run ahead of it.

1. `npm version 1.0.0-rc.5 --no-git-tag-version` (package.json + package-lock.json), commit.
2. `npm run desktop:dist` (build + `electron-builder --win --publish never`) with no `dist-desktop` output from
   earlier releases (move it aside first).
3. `npm run desktop:verify` (set `AHAROS_PACKAGE_DIR` if the unpacked app is not `dist-desktop\win-unpacked`) and the
   packaged `desktop:e2e`.
4. `Get-FileHash -Algorithm SHA256` on Setup, Portable and `.blockmap`; write `docs/desktop-release-rc5.md` and
   `docs/desktop-release-rc5-manifest.json` in the shape of the rc4 ones; commit.
5. Do **not** run `node scripts/site/release-manifest.mjs`, upload or publish without approval.

## 9. Bring results back (no GitHub)

Commit results on `feat/four-features` on the test PC (updated progress.md, any fixes), then bundle only the new
commits, based on the HEAD named in README-TRANSFER.md:

```powershell
git bundle create C:\transfer\restora-four-features-results.bundle <transfer HEAD>..feat/four-features
(Get-FileHash -Algorithm SHA256 C:\transfer\restora-four-features-results.bundle).Hash
```

On the laptop, fetch into a remote-tracking ref (Git refuses to update a branch checked out in a worktree):

```powershell
cd C:\Users\ADMIN\Downloads\food\.claude\worktrees\four-features
git bundle verify <path>\restora-four-features-results.bundle
git fetch <path>\restora-four-features-results.bundle feat/four-features:refs/remotes/testpc/feat/four-features
git log --oneline feat/four-features..testpc/feat/four-features     # review
git merge --ff-only testpc/feat/four-features
```

Do not put `dist-desktop`, databases or `node_modules` in a bundle; copy installers separately with their SHA-256.
