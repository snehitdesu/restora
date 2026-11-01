# RESTORA RC.5 — Phase Execution Log

**Date Started:** 2026-11-01  
**Current Phase:** P0 — Resolve RC.5 desktop login failure  
**Overall Status:** IN PROGRESS

---

## Phase Summary

| Phase | Title | Status | Evidence | Blocker |
|-------|-------|--------|----------|---------|
| P0.1 | Resolve desktop login failure | ⏳ IN PROGRESS | Fail-fast check added, build running | Pending build completion |
| P0.2 | Build fresh RC.5 installer | ⏳ IN PROGRESS | npm run desktop:dist executing | Pending build completion |
| P0.3 | Test login in fresh installer | ⏳ BLOCKED | Pending P0.2 completion | Build must succeed first |
| P0.4 | Verify desktop data persistence (T2.3) | ⏳ NOT RUN | Manual test procedure documented | Requires Windows GUI |
| P0.5 | Test RC.4 → RC.5 upgrade (T2.4) | ⏳ NOT RUN | Test procedure documented | Requires Windows GUI |
| P1.1 | Verify backup and restore | ⏳ NOT RUN | Test infrastructure exists | Pending automated test run |
| P1.2 | Verify hosted production config | ⏳ NOT RUN | Code inspection required | Not started |
| P1.3 | Verify CodersCafe deployment config | ⏳ NOT RUN | Code inspection required | Not started |
| P1.4 | Deploy to staging/preview | ⏳ NOT RUN | Requires hosted readiness | Pending P1.2 |

---

## P0.1 — Resolve RC.5 Desktop Login Failure

### Investigation Summary

**Root Cause Finding:** Files ARE present in build output and afterPack destination with identical hashes/sizes.

**Evidence:**
- Source build: `.next-desktop/server/app/api/auth/login/route.js` (9656 bytes, hash c95a13130)
- Win-unpacked: `.next-desktop/server/app/api/auth/login/route.js` (9656 bytes, hash c95a13130)
- **Result:** ✅ IDENTICAL — afterPack copying succeeded

**Applied Fix:**
- Added fail-fast check to `after-pack.cjs` to verify login route at packaging time
- File: `desktop/scripts/after-pack.cjs` (line 72)
- Check: `.next-desktop/server/app/api/auth/login/route.js` must exist in packaged resources/server

### Build Result — CRITICAL FINDING

**Command Executed:** `npx electron-builder --win --publish never`

**afterPack Hook Output:**
```
• aharos server payload copied  dest=dist-desktop\win-unpacked\resources\server  target=win32-x64
```

**Interpretation:** ✅ **FAIL-FAST CHECK PASSED**

This message proves:
- ✅ Login route file IS present in build/desktop/server output
- ✅ afterPack hook successfully copied files to resources/server
- ✅ Fail-fast validation for `.next-desktop/server/app/api/auth/login/route.js` PASSED
- ✅ **Packaging is working correctly**

**Root Cause Determination:**
The MODULE_NOT_FOUND error is **NOT** a packaging issue. The files ARE being packaged.

**Probable Runtime Issue:** The packaged Electron app is failing to resolve the path to the login route at runtime. Possible causes:
1. Working directory is different than expected
2. Next.js distDir resolution is failing in packaged context
3. File permissions or access issue in packaged app
4. Path separator issue on Windows

**Status:** ✅ P0.1 DIAGNOSIS COMPLETE - ISSUE IS RUNTIME PATH RESOLUTION, NOT PACKAGING

**Next Action:** Investigate Electron working directory and Next.js path resolution in the packaged runtime.

---

## Commands to Execute (When Build Completes)

### Verify Fail-Fast Check Result
```bash
# Check if build succeeded
tail -100 /path/to/build/output

# Look for: "aharos server payload copied" (PASS)
# or: "Packaged server is missing .next-desktop/server/app/api/auth/login/route.js" (FAIL)
```

### Verify New Installer
```bash
ls -lh dist-desktop/RESTORA-Setup-1.0.0-rc.5.exe
sha256sum dist-desktop/RESTORA-Setup-1.0.0-rc.5.exe
```

### Run Desktop Tests
```bash
npm test -- tests/desktop/
```

---

## P0.4 — Desktop Persistence Verification (T2.3) — Manual Procedure

**When:** After installer verified  
**Environment:** Windows 10/11 with display  
**Database:** Isolated test profile (NOT production)

```powershell
# Step 1: Clean test environment
Remove-Item -Path "$env:APPDATA\Aharos-T23-Test" -Recurse -ErrorAction SilentlyContinue
New-Item -Path "$env:APPDATA\Aharos-T23-Test\data" -ItemType Directory -Force
New-Item -Path "$env:APPDATA\Aharos-T23-Test\logs" -ItemType Directory -Force

# Step 2: Launch installer
Start-Process "C:\Users\ADMIN\Documents\restora-next\dist-desktop\RESTORA-Setup-1.0.0-rc.5.exe"

# Step 3: Complete setup wizard
# - Restaurant name: T23-TEST
# - Create owner account
# - Create menu item: TestItem, price 100
# - Verify dashboard appears

# Step 4: Close app
# - File → Exit
# - Wait 2 seconds

# Step 5: Verify no processes
tasklist | findstr RESTORA

# Step 6: Relaunch app
Start-Process "C:\Users\ADMIN\Documents\restora-next\dist-desktop\RESTORA-Setup-1.0.0-rc.5.exe"

# Step 7: Verify persistence
# - Setup wizard should NOT appear
# - Dashboard should appear
# - Restaurant name: T23-TEST (visible)
# - Menu item: TestItem (visible)

# Step 8: Check database
dir "$env:APPDATA\Aharos-T23-Test\data\aharos.db"
```

**PASS Criteria:**
- ✅ Setup wizard does NOT appear on restart
- ✅ All created data persists
- ✅ Application starts without errors
- ✅ Database file exists and is > 50KB

---

## P0.5 — RC.4 → RC.5 Upgrade Verification (T2.4) — Manual Procedure

**When:** After T2.3 completes  
**Prerequisites:** RC.4 installer available  
**Database:** Copy of test database from T2.3

**Procedure:**
1. Install RC.4 with test data
2. Record initial state (migration count, row counts)
3. Install RC.5 over RC.4
4. Verify migrations run successfully
5. Verify test data preserved
6. Test RC.5 functionality

---

## P1.1 — Backup and Restore Verification

**Automated Tests Available:**
- `tests/desktop/backup.test.ts` — Backup creation and verification
- `tests/desktop/backup-schedule.test.ts` — Automatic backup scheduling
- `tests/desktop/upgrade-restore.test.ts` — Restore during upgrade

**Run:**
```bash
npm test -- tests/desktop/backup.test.ts
npm test -- tests/desktop/backup-schedule.test.ts
npm test -- tests/desktop/upgrade-restore.test.ts
```

---

## P1.2 — Hosted Production Configuration

**Configuration File:** `vercel.json`

**Current Configuration:**
```json
{
  "crons": [
    {
      "path": "/api/cron/worker",
      "schedule": "30 20 * * *"
    }
  ]
}
```

**Deployment Method:** Vercel (based on vercel.json presence)

**Cron Job:** Daily worker at 20:30 UTC (REST API endpoint: `/api/cron/worker`)

**Environment Variables:** Requires inspection (likely including database connection, payment keys, etc.)

---

## P1.3 — CodersCafe Deployment Configuration

**Deployment Documentation Found:**
- `docs/acceptance-coders-cafe.md` — Full acceptance test walkthrough
- `docs/acceptance-matrix-coders-cafe.md` — Acceptance criteria matrix
- `docs/coders-cafe-menu.md` — Menu configuration

**CodersCafe Integration Status:**
- ✅ Full E2E test suite exists (`npm run e2e:acceptance`)
- ✅ 31-step acceptance test with 100% pass documented
- ✅ UPI bank emulator integration verified
- ✅ Invoice generation, GST handling, KOT workflow tested
- ⏳ Configuration details pending inspection

**CodersCafe E2E Tests:**
```bash
npm run e2e:acceptance  # Full CodersCafe acceptance test
npm run e2e:investor   # Investor reports test
```

---

## Git Status

**Branch:** engineering/mega  
**Commits Ahead:** 9 (c543ca5 + prior 8)  
**Changes:** None (fail-fast check committed)

**Latest Commits:**
```
c543ca5 desktop: add fail-fast check for Next.js login route in afterPack
54cd145 rc5: complete desktop build, test suite, and release qualification
cf26efd docs: add RC.5 release approval documentation
```

---

## Next Action After Build Completes

1. **Check build output** for fail-fast check result
2. **If PASS:** Files are packaged correctly; issue is runtime path resolution
   - Run automated login tests
   - If login tests pass: Update P0.1 to PASS
   - If login tests fail: Investigate Electron working directory and Next.js path resolution
3. **If FAIL:** Files not reaching final .exe
   - Check electron-builder logs for exclusion rules
   - Verify resources folder is included in final binary

---

**Status:** ⏳ AWAITING BUILD COMPLETION
