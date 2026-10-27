# Four features — Phase 5 verification on macOS (Apple Silicon)

The macOS arm64 version of [verification-procedure.md](verification-procedure.md) (the Windows procedure, which stays
authoritative for Windows). Written for a MacBook Pro M4 Pro. Every command is zsh and comes from `package.json`
scripts or `.github/workflows/ci.yml` (jobs `sqlite`, `postgres`, `web-e2e`, `web-e2e-postgres`, `desktop-macos`).
Nothing here changes Windows behaviour: no source, config or script is edited, only run.

Record each result (command, totals, exit code, machine = "MacBook Pro M4 Pro, macOS <version>") in
`docs/four-features/progress.md` under a new "Phase 5 — macOS" heading.

## What macOS can and cannot verify

| Area | macOS | Notes |
|---|---|---|
| Typecheck, lint, Prisma validate, SQLite + PostgreSQL migration drift | yes | same commands as CI |
| Full SQLite suite, full PostgreSQL suite (incl. the part shard 4 never reached on the laptop) | yes | one run each, not sharded |
| Restaurant-day integration (SQLite and PostgreSQL) | yes | |
| RC.4 → new schema upgrade rehearsal (synthetic RC.4 database) | yes | |
| `next build`, browser E2E (SQLite and PostgreSQL), investor + acceptance suites | yes | CI runs these on Linux; the browser is the same Chromium |
| Desktop: `desktop:build`, unpacked `desktop:e2e`, `.app` package, `desktop:verify` | yes | the CI `desktop-macos` job, arm64 |
| **Windows desktop E2E, Windows `desktop:verify` (Aharos.exe), NSIS/portable installer acceptance** | **no — PENDING** | Windows only (`win:` targets, `Aharos.exe`) |
| **Clean-Windows install, RC.4 → RC.5 upgrade of an installed Windows app** | **no — PENDING** | needs Windows (VM) |
| **Epson USB receipt printer, cash-drawer kick, part-payment slip on paper** | **no — PENDING** | on-site Windows hardware |
| RC.5 packaging (`desktop:dist`, version bump) | **not now** | needs the version decision; never on this pass |

One test is platform-gated by design: `tests/desktop/shell-policy.test.ts` runs its POSIX-path case on macOS and skips
the Windows-path case, so the macOS skip count differs from the laptop's (laptop baseline: 235 files, 2,828 passed,
11 skipped, 0 failed).

## Safety

- Never point anything at `~/Library/Application Support/Aharos` (the macOS app-data folder, the equivalent of
  `%APPDATA%\Aharos`). Do not install RESTORA (no DMG is built; do not copy the `.app` to /Applications).
- No `.env` in the clone. Every database below is a throwaway file under `$W` or a fresh PostgreSQL database in a
  disposable container/cluster. Never reuse a PostgreSQL database between runs.
- Do not change `package.json` `version` (stays `1.0.0-rc.4`), do not push, do not run
  `node scripts/site/release-manifest.mjs`.

## 0. Preflight (Apple Silicon)

```zsh
uname -m                                   # arm64
sysctl -n sysctl.proc_translated           # 0  (1 = this shell runs under Rosetta: open a native terminal)
sw_vers                                    # record the macOS version
sysctl -n machdep.cpu.brand_string         # Apple M4 Pro
echo "$(( $(sysctl -n hw.memsize) / 1073741824 )) GB RAM"; memory_pressure | tail -1   # 16 GB+; "free percentage"
df -h ~                                    # ~15 GB free: node_modules x2, .next, dist-desktop, Docker image
xcode-select -p                            # Command Line Tools present (git; native modules)
git --version
ls -d ~/Library/Application\ Support/Aharos 2>/dev/null || echo "no Aharos app data (good)"
```

**Node 24.20.0, native arm64** (the laptop and the RC.4 build used it; CI uses Node 22). With fnm (`brew install fnm`)
or nvm:

```zsh
fnm install 24.20.0 && fnm use 24.20.0     # or: nvm install 24.20.0 && nvm use 24.20.0
node -v                                    # v24.20.0
node -p process.arch                       # arm64  (x64 = Rosetta Node: Prisma/sharp/Electron would be x64 — reinstall)
npm -v
```

**Raise the open-file limit** for this shell (macOS defaults to 256; `next build` and Playwright exceed it):

```zsh
ulimit -n 10240
```

## 1. Clone, install, workspace

```zsh
cd <folder holding the bundle>
shasum -a 256 restora-feat-four-features-<head>.bundle      # must equal README-TRANSFER.md / SHA256SUMS.txt
shasum -a 256 -c SHA256SUMS.txt                              # "OK"
git bundle verify restora-feat-four-features-<head>.bundle   # "The bundle records a complete history"
git clone -b feat/four-features restora-feat-four-features-<head>.bundle ~/work/restora
cd ~/work/restora
git rev-parse HEAD                                           # must equal the HEAD in README-TRANSFER.md
git status --short                                           # empty
ls .env 2>/dev/null && echo "STOP: remove .env" || echo "no .env (good)"

npm ci                                   # native arm64 Prisma engine, sharp, Electron come from here; never copy node_modules
npx playwright install chromium          # required before any browser or desktop E2E (CI does it)
```

Workspace for throwaway databases and evidence (outside the repo):

```zsh
export W=~/restora-verify; export EV=$W/evidence; mkdir -p $W $EV
{ uname -a; sw_vers; node -v; node -p process.arch; npm -v; git rev-parse HEAD; npx prisma -v; } > $EV/00-env.txt 2>&1
```

**Evidence helper** — paste once per shell. Each step writes `$EV/<name>.log` (command, full output, exit code) and a
line in `$EV/summary.txt`:

```zsh
run() {
  local name=$1; shift
  print -r -- "\$ $*" > $EV/$name.log
  { "$@" } 2>&1 | tee -a $EV/$name.log
  local rc=${pipestatus[1]}
  print "exit=$rc" | tee -a $EV/$name.log
  print "$(date '+%F %T') $name exit=$rc" >> $EV/summary.txt
  return $rc
}
```

Use `env VAR=value cmd …` inside `run` when a step needs an environment variable for just that command.

## 2. SQLite: static checks, migrations, full suite

`prisma/schema.prisma` reads `env("DATABASE_URL")` and there is no `.env`, so set the same throwaway file CI sets
(relative to `prisma/`, git-ignored; the tests and E2E use their own databases regardless):

```zsh
export DATABASE_URL="file:./ci-build.db"
run 01-prisma-validate   npx prisma validate
run 02-sqlite-deploy     env DATABASE_URL="file:./ci-deploy.db" npx prisma migrate deploy      # 37 migrations, fresh file
run 03-sqlite-status     env DATABASE_URL="file:./ci-deploy.db" npx prisma migrate status
run 04-sqlite-drift      npx prisma migrate diff --from-migrations prisma/migrations \
                           --to-schema-datamodel prisma/schema.prisma \
                           --shadow-database-url "file:./ci-shadow.db" --exit-code             # exit 0 (2 = drift)
run 05-typecheck         npm run typecheck
run 06-lint              npm run lint
run 07-sqlite-full       npm test                                    # all files in ONE run (no shards)
run 08-restaurant-day-sqlite npx vitest run tests/integration/restaurant-day.test.ts tests/qa/restaurant-day.test.ts
```

Expected: 01–06 exit 0; 07 = 235 files, 0 failed (skips may differ by the platform-gated test above); 08 = 7 + 3 passed.
`npm test` builds its own `prisma/test-<pid>.db` and deletes it at the end.

## 3. Next.js production build and browser E2E (SQLite)

Still with `DATABASE_URL=file:./ci-build.db` exported. E2E uses its own `prisma/e2e.db`, one worker, ports 3210 /
3220 / 3230 / 3298 / 3299 (free them first: `lsof -nP -iTCP:3210 -sTCP:LISTEN`).

```zsh
run 10-e2e-sqlite        npm run e2e                 # = npm run build && playwright test (every e2e/*.spec.ts)
run 11-e2e-investor      npm run e2e:investor
run 12-e2e-acceptance    npm run e2e:acceptance
unset DATABASE_URL
```

Must pass: `e2e/split-billing.spec.ts` (SPLIT-001..003), `e2e/reservations.spec.ts` (RES-002..004),
`e2e/guests.spec.ts` (RES-001). To show them separately (no rebuild needed):

```zsh
run 13-e2e-four-features npx playwright test e2e/split-billing.spec.ts e2e/reservations.spec.ts e2e/guests.spec.ts
```

Known intermittent: React #418 on the vendor page at 390 px (slow server + slow HTML). Rerun that spec once and record
both results. Reports: `e2e/.report*`, traces `e2e/.results*`, acceptance evidence `e2e/.evidence-acceptance`.

## 4. PostgreSQL 16 (disposable)

Match CI: role `aharos` / password `aharos`, server time zone **`Asia/Kolkata`** (deliberately non-UTC: raw SQL must not
depend on the session zone). Either option; port 55432 avoids clashing with any PostgreSQL already on 5432.

**A. Docker Desktop** (Apple Silicon build; `postgres:16` is multi-arch, runs native arm64):

```zsh
docker run -d --name restora-pg -p 55432:5432 -e POSTGRES_USER=aharos -e POSTGRES_PASSWORD=aharos \
  -e POSTGRES_DB=aharos_ci -e TZ=Asia/Kolkata -e PGTZ=Asia/Kolkata postgres:16
until docker exec restora-pg pg_isready -U aharos -d aharos_ci; do sleep 1; done
docker exec restora-pg psql -U aharos -d aharos_ci -Atc "SHOW timezone"      # Asia/Kolkata
docker exec restora-pg psql -U aharos -d aharos_ci -Atc "SHOW server_version" # 16.x
mkdb() { docker exec restora-pg createdb -U aharos "$1"; }
```

**B. Homebrew PostgreSQL 16, throwaway cluster** (no brew service, nothing on 5432):

```zsh
brew install postgresql@16; export PATH="$(brew --prefix postgresql@16)/bin:$PATH"
initdb -D $W/pg16 -U aharos --auth=trust -E UTF8 --locale=C
print "timezone = 'Asia/Kolkata'\nport = 55432\nlisten_addresses = '127.0.0.1'\nmax_connections = 200" >> $W/pg16/postgresql.conf
pg_ctl -D $W/pg16 -l $W/pg16.log start
psql -h 127.0.0.1 -p 55432 -U aharos -d postgres -Atc "SHOW timezone"        # Asia/Kolkata
mkdb() { createdb -h 127.0.0.1 -p 55432 -U aharos "$1"; }
```

Then, for either:

```zsh
export PG="postgresql://aharos:aharos@127.0.0.1:55432"
for db in aharos_deploy aharos_shadow aharos_security aharos_test aharos_rday aharos_e2e; do mkdb $db; done
```

Every step uses a **fresh, never-used** database: the global test setup and `db:pg:deploy` only run
`prisma migrate deploy`; nothing is reset. For any rerun create new names (`aharos_test_2`, …).

## 5. PostgreSQL: deploy, drift, security subset, full suite, restaurant-day

Same order as the CI `postgres` job. `prisma/postgres/schema.prisma` is git-ignored and generated by
`scripts/pg-schema.mjs`; its datasource reads `DATABASE_URL`, so the deploy/drift steps set it to a PostgreSQL URL.

```zsh
export DATABASE_URL="$PG/aharos_deploy"
run 20-pg-deploy         npm run db:pg:deploy        # pg-schema.mjs + prisma migrate deploy (the production command)
run 21-pg-status         npx prisma migrate status --schema prisma/postgres/schema.prisma
run 22-pg-drift-shadow   npx prisma migrate diff --from-migrations prisma/postgres/migrations \
                           --to-schema-datamodel prisma/postgres/schema.prisma \
                           --shadow-database-url "$PG/aharos_shadow" --exit-code       # exit 0
run 23-pg-drift-deployed npx prisma migrate diff --from-url "$PG/aharos_deploy" \
                           --to-schema-datamodel prisma/postgres/schema.prisma --exit-code  # exit 0
run 24-pg-generate       npx prisma generate --schema prisma/postgres/schema.prisma
run 25-pg-typecheck      npm run typecheck           # against the PostgreSQL client
unset DATABASE_URL

# CI's security / tenant-isolation / payments / idempotency / concurrency / Decimal subset
run 26-pg-security       env TEST_DATABASE_URL="$PG/aharos_security" npx vitest run \
  tests/api/security.test.ts tests/api/routes.test.ts tests/auth tests/domain/org-isolation.test.ts \
  tests/domain/payment-balance.test.ts tests/domain/idempotency-refunds.test.ts tests/domain/webhook-tenant.test.ts \
  tests/domain/webhooks-reconciliation.test.ts tests/domain/pos-backend.test.ts \
  tests/domain/reservation-concurrency.test.ts tests/db

# The whole suite in one run (the laptop only finished shards 1-3: 577 + 1,007 + 623 passed)
run 27-pg-full           env TEST_DATABASE_URL="$PG/aharos_test" npm run test:pg

# Restaurant-day on PostgreSQL (never run there before)
run 28-pg-restaurant-day env TEST_DATABASE_URL="$PG/aharos_rday" npx vitest run \
  tests/integration/restaurant-day.test.ts tests/qa/restaurant-day.test.ts
```

Expected for 28: 0 failed; the backup / restart / restore steps (integration "30-34", qa "backup and restore …") are
skipped on PostgreSQL by design (SQLite desktop backups), so fewer pass than in step 08.

Browser E2E on PostgreSQL (CI `web-e2e-postgres`; not `npm run build`, which would regenerate the SQLite client):

```zsh
run 29-pg-schema         npm run db:pg:schema
run 30-pg-generate       npx prisma generate --schema prisma/postgres/schema.prisma
run 31-pg-build          env DATABASE_URL="$PG/aharos_e2e" npx next build
run 32-pg-e2e            env E2E_DATABASE_URL="$PG/aharos_e2e" npx playwright test
run 33-sqlite-client     npx prisma generate      # put the SQLite client back (npm test / npm run build also do)
```

## 6. Security and financial-integrity regressions (SQLite, focused)

These are all inside the full runs above; run them again by name so the evidence shows them explicitly:

```zsh
run 40-finance-sqlite npx vitest run \
  tests/domain/split-billing.test.ts tests/api/split-billing-routes.test.ts tests/ui/split-billing.test.tsx \
  tests/domain/bill-split.test.ts tests/domain/guest-split-reorder.test.ts tests/domain/payment-balance.test.ts \
  tests/domain/idempotency-refunds.test.ts tests/domain/webhooks-reconciliation.test.ts tests/domain/money-desk.test.ts \
  tests/domain/finance.test.ts tests/db/decimal-precision.test.ts \
  tests/domain/rfq.test.ts tests/api/rfq-routes.test.ts tests/domain/reservation-lifecycle.test.ts \
  tests/api/reservation-routes.test.ts tests/domain/replenishment-alerts.test.ts tests/api/replenishment-routes.test.ts \
  tests/api/security.test.ts tests/api/routes.test.ts tests/auth tests/domain/org-isolation.test.ts
```

PostgreSQL coverage of the same is in steps 26–28. Expected: 0 failed.

## 7. RC.4 → new schema upgrade rehearsal (synthetic RC.4 database)

The laptop rehearsal used a copy with 0 bookings and 0 supplier links. Here a **synthetic** RC.4 database is built from
the RC.4 commit itself (`ec655bc`, `1.0.0-rc.4`, 33 migrations) with RC.4's own demo seed, which wipes the (new, empty)
file and creates reservations and vendor-material links. No real restaurant data is involved.

```zsh
git worktree add $W/rc4-src ec655bc                       # read-only use; a second checkout at RC.4
cd $W/rc4-src && npm ci && npx prisma generate            # RC.4's own Prisma client (separate node_modules)
mkdir -p $W/rc4-db
run 50-rc4-deploy env DATABASE_URL="file:$W/rc4-db/aharos.db" npx prisma migrate deploy   # 33 migrations
run 51-rc4-seed   env DATABASE_URL="file:$W/rc4-db/aharos.db" npm run db:seed               # RC.4 demo data
sqlite3 $W/rc4-db/aharos.db "SELECT (SELECT COUNT(*) FROM _prisma_migrations), (SELECT COUNT(*) FROM Reservation), (SELECT COUNT(*) FROM VendorMaterial);"
cd ~/work/restora
cp $W/rc4-db/aharos.db $W/rc4-copy.db                     # the rehearsal reads a COPY
run 52-rc5-rehearsal npx tsx scripts/ops/rc5-upgrade-rehearsal.ts $W/rc4-copy.db $W/rehearsal-work   # work dir must not exist or be empty
```

Pass = `copyMatchesSource: true`, `before.applied: 33`, `applied` = the 4 new migrations (split_bill_shares,
reservation_lifecycle, replenishment_alerts, supplier_rfq), `rowCountsUnchanged: true`, `integrityAfter: "ok"`,
`foreignKeyProblems: 0`, 7 `newTables`, `reservationDefaults.held90` = `bookings` (> 0), `vendorRulesNull.noRules` =
`links` (> 0), `secondStart.applied: 0`, `after.applied: 37`, `backupVerifies.ok: true`, `sourceUnchanged: true`.

Afterwards: `git worktree remove $W/rc4-src` (from `~/work/restora`).

## 8. Desktop on macOS (CI `desktop-macos`, arm64)

Builds and checks the macOS `.app` in `dist-desktop/` only; nothing is installed. `CSC_IDENTITY_AUTO_DISCOVERY=false`
(as CI) keeps electron-builder from signing with any certificate in your keychain; the result is ad-hoc signed.

```zsh
export NEXT_TELEMETRY_DISABLED=1 CSC_IDENTITY_AUTO_DISCOVERY=false
test "$(node -p process.arch)" = arm64 && echo "arch ok"
run 60-desktop-build     npm run desktop:build       # next standalone payload + secret scan
run 61-desktop-e2e       npm run desktop:e2e         # unpacked build, temporary AHAROS_DATA_DIR (never the real app data)
run 62-desktop-pack      npx electron-builder --mac --dir --publish never   # dist-desktop/mac-arm64/RESTORA.app, no DMG
run 63-desktop-verify    npm run desktop:verify      # fuses, upgrade from previous release, launch attacks, asar integrity
run 64-desktop-e2e-pkg   env AHAROS_DESKTOP_EXE="dist-desktop/mac-arm64/RESTORA.app/Contents/MacOS/RESTORA" npm run desktop:e2e
ls -d ~/Library/Application\ Support/Aharos 2>/dev/null || echo "no Aharos app data (good)"
```

64 (packaged E2E) is not in CI for macOS; record it as extra. Do not run `npx electron-builder --mac` without `--dir`
(the DMG) or `npm run desktop:dist:mac`: not needed for Phase 5, and RC.5 packaging waits for the version decision.

## 9. Finish and collect evidence

```zsh
docker rm -f restora-pg                      # option A; option B: pg_ctl -D $W/pg16 stop && rm -rf $W/pg16
git status --short                            # only your progress.md edit (and any fix) should show
cat $EV/summary.txt                           # every step exit=0 (or explained in progress.md)
tar -czf ~/restora-phase5-macos-evidence.tgz -C $W evidence
```

Copy the totals from each log (vitest "Test Files … Tests …" lines, Playwright "N passed", `desktop:verify` "N/N") into
progress.md. If a real bug is found: fix it, rerun the affected tests and the full suite that contains them, commit on
`feat/four-features` with a message saying what failed and how it was verified. Return the commits as in section 10.

## 10. Bring results back to the Windows laptop (no GitHub)

```zsh
git log --oneline <transfer HEAD>..feat/four-features          # what goes back
git bundle create ~/restora-four-features-macos-results.bundle <transfer HEAD>..feat/four-features
shasum -a 256 ~/restora-four-features-macos-results.bundle > ~/restora-four-features-macos-results.sha256
```

`<transfer HEAD>` is the HEAD named in README-TRANSFER.md. Carry the bundle, its `.sha256` and the evidence `.tgz`.
On the laptop (PowerShell):

```powershell
cd C:\Users\ADMIN\Downloads\food\.claude\worktrees\four-features
(Get-FileHash -Algorithm SHA256 <path>\restora-four-features-macos-results.bundle).Hash
git bundle verify <path>\restora-four-features-macos-results.bundle
git fetch <path>\restora-four-features-macos-results.bundle feat/four-features:refs/remotes/macpc/feat/four-features
git log --oneline feat/four-features..macpc/feat/four-features     # review every commit
git merge --ff-only macpc/feat/four-features
```

Never put `node_modules`, `dist-desktop`, `.next` or any database in a bundle; macOS-built binaries are useless on
Windows anyway.

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `Environment variable not found: DATABASE_URL` (P1012) | no `.env` by design: export the throwaway URL for that section (§2, §5) |
| `the URL must start with the protocol postgresql://` | a `file:` `DATABASE_URL` is still exported during a PostgreSQL step: `unset DATABASE_URL` |
| SQLite tests fail with `URL must start with file:` after §5 | the PostgreSQL client is still generated: `npx prisma generate` (`npm test` does it itself) |
| `EMFILE: too many open files` | `ulimit -n 10240` in that shell |
| E2E `port 3210 already in use` | an old `next start` is left: `lsof -nP -iTCP:3210 -sTCP:LISTEN`, then `kill <pid>`; or `E2E_PORT=3310` |
| Prisma / sharp / Electron "wrong architecture" or `darwin-x64` engines | Node is x64 (Rosetta): install native arm64 Node, `rm -rf node_modules && npm ci` |
| PostgreSQL tests: "relation already exists", odd counts | the database was reused: create a new one, never reset an old one |
| PostgreSQL date-range test differs from CI | server time zone is not Asia/Kolkata: `SHOW timezone` |
| `desktop:verify`: package "not found" | it needs `dist-desktop/mac-arm64/RESTORA.app` from step 62 first |
| after-pack refuses the package arch | the payload was built by a different-arch Node: rebuild from step 60 with arm64 Node |
| macOS asks to allow "RESTORA"/"Aharos" network access during E2E | allow (local loopback only) or deny; neither affects the result |
| React #418 on the vendor page at 390 px | known intermittent; rerun that spec once, record both results |
