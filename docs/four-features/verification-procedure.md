# Four features — remaining verification on a better-equipped PC

The development laptop (8 GB RAM, usually 0.3–0.8 GB free) cannot run the web build, browser E2E, the desktop
build / package / desktop E2E, or the full PostgreSQL regression to completion (see progress.md, Phase 5). This is the
procedure to finish them elsewhere. Record every result (command, totals, exit code, machine) in progress.md.

## Machine

- Windows 11, **16 GB RAM or more** (`next build` peaks near 3 GB; PostgreSQL + vitest ~1.5 GB), Node **24.20.0**,
  PostgreSQL **16** (local service, Docker `postgres:16`, or portable binaries), Git.
- No RESTORA installed, or one whose data you do not care about. Never point any step at a real restaurant's
  `%APPDATA%\Aharos`. A clean VM is best: it also gives the clean-Windows install check.
- No `.env` with a real `DATABASE_URL`. The tests make their own databases.

## 1. Move the branch (it is not pushed)

On the laptop:

```bash
git -C .claude/worktrees/four-features bundle create restora-four-features.bundle feat/four-features
git bundle verify restora-four-features.bundle
```

On the test PC:

```bash
git clone restora-four-features.bundle restora && cd restora && git checkout feat/four-features
git log -1 --format=%H        # must equal the laptop's `git rev-parse feat/four-features`
npm ci
```

## 2. Static checks (expected: all exit 0)

```bash
npm run typecheck
npx eslint --no-eslintrc -c .eslintrc.json --ext .js,.jsx,.ts,.tsx,.mjs src   # `npm run lint` is fine outside a nested worktree
npx prisma migrate diff --from-migrations prisma/migrations --to-schema-datamodel prisma/schema.prisma \
  --shadow-database-url "file:./shadow-check.db" --script                      # expected: "This is an empty migration."
```

## 3. Unit / integration suites

SQLite (expected baseline from the laptop: 235 files; 2,828 passed, 11 skipped, 0 failed; run in one go here):

```bash
npm test
```

PostgreSQL, against a database that does not exist yet (the global setup migrates it; never reuse one):

```bash
TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/restora_test_$(date +%s) npm run test:pg
npx prisma generate     # put the SQLite client back afterwards
```

Laptop reference, shards 1–3 of 4 (the 4th crashed on memory): 577 + 1,007 + 623 passed, 50 + 1 + 20 skipped,
0 failed. Also run the PostgreSQL drift check (empty migration expected):

```bash
node scripts/pg-schema.mjs && git diff --exit-code prisma/postgres/schema.prisma
npx prisma migrate diff --from-migrations prisma/postgres/migrations --to-schema-datamodel prisma/postgres/schema.prisma \
  --shadow-database-url postgresql://postgres@127.0.0.1:5432/shadow_$(date +%s) --script
```

## 4. Web build and browser E2E

```bash
npm run build
npm run e2e:test          # full suite; uses prisma/e2e.db, one worker
```

Must pass in particular: `e2e/split-billing.spec.ts` (SPLIT-001..003), `e2e/reservations.spec.ts` (RES-002..004),
`e2e/guests.spec.ts` (RES-001). Known intermittent: React #418 on the vendor page at 390 px (slow server + slow HTML);
rerun that one spec once and record both results, do not hide it.

## 5. Desktop

```bash
npm run desktop:build
npm run desktop:verify
npm run desktop:e2e       # uses a temporary AHAROS_DATA_DIR, never %APPDATA%\Aharos
```

Packaging an RC.5 installer (`npm run desktop:dist`) first needs a version decision: package.json is still
`1.0.0-rc.4`, and the website release manifest must not run ahead of it. Do not publish the result.

## 6. Upgrade rehearsal on a richer RC.4 database

The laptop rehearsal passed on a copy with 0 bookings and 0 supplier links. Repeat it on a COPY of an RC.4 database
that has reservations and vendor-material links (a demo/test restaurant, never a live one):

```bash
npx tsx scripts/ops/rc5-upgrade-rehearsal.ts <copy-of-rc4-aharos.db> <new-empty-dir>
```

Pass = `rowCountsUnchanged: true`, `integrityAfter: "ok"`, `foreignKeyProblems: 0`, `held90` = bookings,
`noRules` = links, `secondStart.applied: 0`, `backupVerifies.ok: true`, `sourceUnchanged: true`.

## 7. Hardware (on-site)

Epson USB receipt printer (paper out, cover open, reprint), cash drawer kick on cash payments, the part-payment
acknowledgment slip. Record model, driver, Windows printer name.
