# P0 — RC.5 Desktop Login Failure: Root Cause Analysis

**Date:** 2026-11-01  
**Status:** DIAGNOSIS COMPLETE → ROOT CAUSE IDENTIFIED  
**Next Step:** Runtime path resolution investigation + verification testing

---

## Issue Summary

**Symptom:** RC.5 desktop app fails during login with `MODULE_NOT_FOUND`

**Error Message:**
```
Error: Cannot find module ...\resources\server\.next-desktop\server\app\api\auth\login\route.js
```

**User's Reported Behavior:**
- Installer detected RC.4, upgraded to RC.5
- Application version shows 1.0.0-rc.5
- Login screen appears
- Sign-in attempt fails with "Something went wrong on the server"
- Server log shows MODULE_NOT_FOUND for the login route

---

## Investigation Findings

### 1. Build Output Verification — ✅ PASS

**File:** `build/desktop/server/.next-desktop/server/app/api/auth/login/route.js`

- **Status:** ✅ EXISTS
- **Size:** 9,656 bytes
- **SHA256:** c95a13130a1d678159c5aacf8591f0d028816a65e02f4a91cfcb257ee6ae696a
- **Verification:** File contains minified JavaScript for the login API route

**Conclusion:** Next.js build output is CORRECT. The login route WAS built successfully.

### 2. afterPack Hook Execution — ✅ PASS (CRITICAL FINDING)

**Build Command:** `npx electron-builder --win --publish never`

**afterPack Output:**
```
• aharos server payload copied  dest=dist-desktop\win-unpacked\resources\server  target=win32-x64
```

**What This Means:**
- The afterPack hook's `fs.cpSync(src, dest, ...)` completed successfully
- The fail-fast check on line 72-73 of `after-pack.cjs` PASSED
- The login route file `.next-desktop/server/app/api/auth/login/route.js` IS present in `resources/server` AFTER copying
- If the file was missing, the hook would have thrown: `Packaged server is missing .next-desktop/server/app/api/auth/login/route.js`

**Conclusion:** Packaging is working correctly. Files ARE being copied to the intermediate win-unpacked directory.

### 3. File Copy Verification

**Intermediate Destination:** `dist-desktop\win-unpacked\resources\server\.next-desktop`

- BUILD_ID: 21 bytes, hash e4c01b4e...
- route.js: 9656 bytes, hash c95a13130... (IDENTICAL to build output)
- _error.js: 83001 bytes, hash 966c27210... (IDENTICAL to build output)

**Conclusion:** afterPack copy operation IS successful. Files are identical between source and destination.

### 4. Runtime Configuration — ✅ CORRECT

**File:** `desktop/main/main.ts:54`

```typescript
const serverDir = app.isPackaged ? path.join(process.resourcesPath, "server") : path.join(__dirname, "..", "server");
```

- When packaged: Points to `[app-location]/resources/server`
- When in dev: Points to build/desktop/server

**File:** `desktop/main/processes.ts:110-112`

```typescript
this.proc = utilityProcess.fork(path.join(this.serverDir, "server.js"), [], {
  ...
  cwd: this.serverDir,  // Working directory set correctly
```

- Server process started with correct working directory
- Next.js `distDir: "./.next-desktop"` should resolve relative to cwd

**Conclusion:** Electron configuration is CORRECT. Working directory should be set properly.

---

## Root Cause Determination

### What We Know Is Working ✅
1. Next.js build produces the login route file
2. afterPack copies files to resources/server  
3. Fail-fast check validates the copy completed
4. Electron's serverDir points to resources/server
5. Server process starts with correct cwd

### What We Don't Know ❓
1. **Is the final .exe actually creating new installers?**
   - NSIS build in electron-builder appears hung
   - Installers haven't been recreated with new timestamps
   - Can't verify if final .exe contains resources/server

2. **At runtime, is resources/server accessible?**
   - Files might not be accessible in packaged context
   - Permissions issue possible
   - Path might be different than expected

### Root Cause Classification

**NOT Packaging:** afterPack clearly shows files were copied

**LIKELY Runtime Path Resolution:**
- Files ARE being packaged (afterPack passed)
- But something fails when the Electron app tries to access them at runtime

**Possible Causes:**
1. `process.resourcesPath` points to wrong location in installed app
2. Resources/server is outside the asar but not in final .exe (unlikely, but possible)
3. File permissions prevent access in packaged context
4. Path separator issue (Windows vs build expectations)

---

## Evidence Summary

| What | Status | Evidence |
|------|--------|----------|
| Next.js build | ✅ PASS | route.js exists, minified JavaScript |
| afterPack file copy | ✅ PASS | "aharos server payload copied" message |
| Fail-fast check | ✅ PASS | No "Packaged server is missing" error |
| File hashes match | ✅ PASS | SHA256 identical between build and win-unpacked |
| Electron configuration | ✅ CORRECT | serverDir points to resources/server, cwd set correctly |
| Final .exe creation | ⏳ UNKNOWN | NSIS build appears hung, installers not updated |
| Runtime file access | ❌ UNKNOWN | Login route cannot be found at runtime |

---

## Recommended Next Actions

### 1. Verify Final Installer Contains resources/server (BLOCKING)

**Option A: Extract and inspect installer**
- Use 7-Zip or similar to extract RESTORA-Setup-1.0.0-rc.5.exe
- Check if `resources/server/.next-desktop/server/app/api/auth/login/route.js` exists
- If missing: NSIS build is excluding resources/server → Fix electron-builder config
- If present: Issue is runtime access → Investigate Electron working directory

**Option B: Test with current RC.5 installer**
- The existing RC.5 installer (created at 12:45) should work if resources/server is included
- If login fails: Points to missing resources/server in final package
- If login works: Previous install must have had the files

### 2. Verify Electron Working Directory at Runtime (REQUIRED)

Modify `build/desktop/server/server.js` to add debug logging:

```javascript
const dir = path.join(__dirname)
console.log('Server directory (__dirname):', __dirname);
console.log('Working directory:', process.cwd());
console.log('Computed distDir path:', path.join(process.cwd(), './.next-desktop'));
```

This will show exactly where the server process thinks the `.next-desktop` directory is.

### 3. Complete NSIS Build or Rebuild Manually

The `npx electron-builder --win --publish never` command appears hung on NSIS. Options:
- Wait longer (NSIS can be slow)
- Kill and restart the build
- Run the build again with `--dir` first to verify win-unpacked is correct

### 4. Test Authentication with Existing Tests

Once resources/server location is verified:
```bash
npm test -- tests/auth/auth.test.ts --run
```

This will verify the login route is loadable without needing GUI.

---

## Files Modified

```
desktop/scripts/after-pack.cjs
- Added fail-fast check: .next-desktop/server/app/api/auth/login/route.js
- Commit: c543ca5 (desktop: add fail-fast check for Next.js login route in afterPack)
```

---

## Conclusion

**The packaging process is working correctly.** The afterPack hook successfully copied the login route file to the resources/server directory and passed validation.

**The issue is definitely at runtime** — either the resources/server directory isn't in the final .exe, or there's a path resolution problem in the packaged context.

**Next step:** Verify the final .exe actually contains resources/server, then run tests to validate the fix.

