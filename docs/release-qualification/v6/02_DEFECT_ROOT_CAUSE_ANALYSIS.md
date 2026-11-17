# 02 — Defect root-cause analysis

## DEF-01: `MODULE_NOT_FOUND` on 50 back-office routes in the first portable session

**Status: probable root cause identified from source and log evidence. NOT reproduced. Not fixed.**

### Evidence (synthetic test data only)

Sources: `C:\RESTORA-RC6-TEST\data\logs\server.log`, `main.log`, `startup.jsonl`. This is the RC.6 test data
directory, not `%APPDATA%\Aharos`.

1. Every error names a file under the portable extraction directory
   `%LOCALAPPDATA%\Temp\3MF9xE2YXgJqGlkJsEEBmKGFi23\resources\server\.next-desktop\server\...`.
2. There are 50 `app\(app)\<route>\page.js` errors, and `pages\_error.js` fails after each one. `_error.js` is a core
   Next.js file that every build has. **So files were missing from disk at that moment.** This was not a route or
   manifest defect.
3. The 50 routes fail **in the exact order of the back-office sidebar** (inventory → procurement → master → customers
   → staff → finance → analytics → reports → exports → anomalies → setup → settings → audit). That is Next.js
   `<Link>` prefetch of every visible sidebar link. Dashboard, menu and tables did not fail.
4. The errors sit between S1's `server started` (17:33:31Z) and S2's start. They did not recur in S2–S6.
5. `main.log` has **one** `starting` line for S1. The single-instance check (`desktop/main/main.ts:90`) runs **before**
   that log line (`main.ts:434`), so a second, rejected instance leaves no trace in `main.log`.
6. S1 took 3 min 45 s from launch to the mode choice (`migrated: 227394 ms`, which includes waiting for the person),
   and 5 min 55 s to the first page. That long first run invites a second double-click.

### Mechanism (read from the build's own launcher template)

`node_modules/app-builder-lib/templates/nsis/portable.nsi` (electron-builder **26.15.3**), as built:

```
StrCpy $INSTDIR "$TEMP\${UNPACK_DIR_NAME}"     ; fixed per build: one KSUID baked into the exe
RMDir /r $INSTDIR                              ; 1. delete the directory
SetOutPath $INSTDIR / File /r ...              ; 2. extract ~138 MB
ExecWait "$INSTDIR\Aharos.exe"                 ; 3. run the app and wait
RMDir /r $INSTDIR                              ; 4. delete the directory again
```

`NsisTarget.js:246`: `if (typeof unpackDirName === "string" || !unpackDirName) UNPACK_DIR_NAME = unpackDirName || generateKsuid()`.
RESTORA sets no `unpackDirName`, so **every launch of a given portable exe uses the same directory**.

When the exe is launched a second time while the first copy runs:

- The launcher deletes every file in the shared directory that is not locked (step 1). Loaded executables, DLLs, the
  Prisma engine and the open `app.asar` survive. JavaScript files that Node already `require`d are closed after reading,
  so they are deleted, but the running server keeps them in its module cache.
- It extracts the payload again (step 2).
- The second `Aharos.exe` loses the single-instance lock and exits silently (finding 5).
- Its launcher then **deletes the directory again** (step 4).

The running server is left with only the modules it had already loaded. Dashboard, menu and tables had already been
loaded by the first page (finding 3). Every route not yet loaded, and `_error.js`, is gone for the rest of that
session (finding 2). The next launch extracts a fresh copy, so S2–S6 are clean (finding 4).

This explains every observation, and no other candidate does:

- **Antivirus scanning** produces `EBUSY`/`EPERM` or slow reads, not `ENOENT` for `_error.js`.
- **A route-manifest defect** would recur every session.
- **The installer build** has no launcher and no step 1 or 4. The mechanism predicts it is **unaffected**.

### What is not proven

- That a second launch actually happened in S1. Windows Prefetch, which would show the launch count, needs
  administrator rights and was not read. The tester did not record double-clicks.
- That nothing else (for example, a `%TEMP%` cleaner) removed the files.

### Reproduction plan (needs approval A-07: launching the portable exe; host-safe with a scratch data directory)

1. On an isolated machine, or on this host with `AHAROS_DATA_DIR` set to a new scratch directory, launch
   `RESTORA-Portable-1.0.0-rc.6.exe`. Wait for the first page.
2. Launch it a second time; wait for the second launcher to exit.
3. Open three back-office pages that have not been visited yet.

**Expected if the analysis is right:**

- Each of those pages shows an error.
- `server.log` holds new `MODULE_NOT_FOUND` lines.
- `dir` of the extraction directory shows most of `resources\server` missing while the app runs.

**Control:** the same with the installed build, which should show no errors.

### Fix options (not implemented)

| Option | Change | Effect | Caveat |
|---|---|---|---|
| **F1 (recommended)** | `portable: { unpackDirName: true }` in `electron-builder.yml` | `UNPACK_DIR_NAME` is not defined, so `$INSTDIR = $PLUGINSDIR\app`, which is unique per launch and removed by NSIS | Note: the documentation says `false`, but in 26.15.3 the code maps `false` to a fixed KSUID. **`false` does not fix it; `true` does.** Verify in the built exe (repro above) |
| F2 | Ship the installer only and drop the portable target | Removes the mechanism | Product decision |
| F3 | App-side guard (detect missing modules, show "close and relaunch") | Mitigation only | Does not remove the cause; not recommended alone |

Regression evidence required for closure: the repro above passes on the F1 build (3 clean first runs plus a
double-launch run), the installed build passes the control, and a check fails the build if `unpackDirName` is not
`true`.

## Other audit areas (status from existing evidence; not re-tested in this audit)

| Area | Status | Source |
|---|---|---|
| Authentication, sessions, step-up, recovery | Implemented and tested (SQLite + PostgreSQL); AUTH-01..08 on the RC.6 line. Better Auth migration blocked at gate B | `docs/v6/*`, phase 1 docs |
| Authorization and tenant isolation | Route authorization sweep green. Foreign ids return 404. **No database row-level security (SEC-V6-01)** | V6 handover |
| Payment correctness | 2–8-way races on both databases; no overpayment or double settlement. Razorpay checkout **retired** (increment 15 excluded) | V6 handover |
| POS idempotency, KDS | Tested L2–L4; KDS recall fix `fe57c5f` | V6 / phase 2 |
| Backup / restore | Desktop suites pass. PostgreSQL drill now in CI (`72d3d57`, synthetic). No provider-level restore rehearsal | CI file |
| Packaged desktop | DEF-01, DEF-02 (unsigned), OI-01..13 | RC.6 report |

## Classification

| ID | Issue | Class |
|---|---|---|
| DEF-02 | Unsigned executables | **P0** for production |
| OI-03 | RC.5 → RC.6 upgrade with data not tested on packaged builds | **P0** (existing installations) |
| AUTH-06-RB | Rolling the cloud back below RC.6 after any sign-in makes scrypt users get 401 (`ANTIDEPLOY_DEPLOY_LOG` §2) | **P0** for the rollback plan; needs a documented forward-fix-only policy |
| MIG-8 | The 8 pending production migrations have never been rehearsed on a restored copy | **P0** for the cloud deploy |
| DEF-01 | Portable `MODULE_NOT_FOUND` | **P1** (portable only; installer predicted unaffected) |
| SEC-V6-01 | No database RLS | P1 (application-level isolation is tested) |
| OI-04/05/06/08/09/13 | Packaged evidence gaps | P1 |
| OI-10 | Physical printing | P1, or excluded from the release promise |
| OBS-01 | 18–25 s warm start; slow `backup-status` | P2 |
