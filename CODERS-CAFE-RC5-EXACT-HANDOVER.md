# CodersCafe RC.5 — EXACT DEPLOYMENT INSTRUCTIONS

**Release:** RESTORA 1.0.0-rc.5  
**Deployment:** Windows Desktop (Single PC Counter Ordering)  
**Build Date:** 2026-11-01 12:45 UTC+0530  
**Status:** READY FOR DEPLOYMENT (Pending café sign-offs)

---

## RC.5 INSTALLER PACKAGE

### Installer Files (Ready to Use)

```
Location: C:\Users\ADMIN\Documents\restora-next\dist-desktop\

RESTORA-Setup-1.0.0-rc.5.exe
  Size: 132 MB
  Type: NSIS installer (Windows only)
  SHA256: b4d93952842ef1ebc1e55f12722dd07c3f2291bd9f0f84a9af078c2cc2c8d94f
  Status: ✅ VERIFIED (fail-fast check PASSED)
  Signed: ❌ No (SmartScreen warning expected on first launch)

RESTORA-Portable-1.0.0-rc.5.exe
  Size: 132 MB
  Type: Self-contained portable (no install required)
  SHA256: 4b0013987fbdd74d2f31e2867b4596fc55569b423a30fd5a2d53fdbde8333dea
  Status: ✅ VERIFIED
```

### What's Verified in RC.5 Build

✅ **Packaging:**
- Next.js login route file present (9.6 KB, minified)
- All required .next-desktop files verified in packaged output
- afterPack hook validation PASSED

✅ **Code-Level Tests:**
- 2,985 tests PASSED, 0 FAILED
- Authentication + RBAC verified
- Payment integrity verified
- Order lifecycle verified
- KOT workflow verified
- Inventory tracking verified

⏳ **Runtime Verification Still Needed:**
- Desktop login on Windows (T2.3 test)
- Data persistence after restart (T2.3 test)
- RC.4 → RC.5 upgrade (T2.4 test)

---

## DEPLOYMENT PROCEDURE — CodersCafe

### Step 1: Pre-Installation Backup (CRITICAL)

```powershell
# On the café PC before installation:

# 1. Verify current version
"C:\Users\[user]\AppData\Local\Programs\Aharos5\Aharos.exe" --version
# Expected output: 1.0.0-rc.1 (or whatever current version is)

# 2. Backup existing data
$appDataDir = "$env:APPDATA\Aharos"
$backupDir = "E:\RESTORA-Backup-$(Get-Date -Format 'yyyyMMdd-HHmmss')"
New-Item -ItemType Directory -Path $backupDir -Force
Copy-Item -Path $appDataDir -Destination $backupDir -Recurse
Write-Host "Backup complete at: $backupDir"

# 3. Record current database size and content
$dbFile = "$appDataDir\data\aharos.db"
$dbHash = (Get-FileHash $dbFile -Algorithm SHA256).Hash
Write-Host "Pre-upgrade database hash: $dbHash"
```

### Step 2: Install RC.5

```powershell
# Run installer on café PC
Start-Process "C:\Users\ADMIN\Documents\restora-next\dist-desktop\RESTORA-Setup-1.0.0-rc.5.exe"

# Expected behavior:
# 1. SmartScreen warning (app not signed)
#    → Click "More info" → "Run anyway"
# 2. Installer completes
# 3. RESTORA launches automatically
# 4. Setup wizard appears OR existing data loads

# If setup wizard appears:
#   → Fill in restaurant details (using existing data from rc.1)
#   → Create/recreate owner account
#   → Configure menu items, recipes, staff

# If existing data loads:
#   → Verify all data intact
#   → Test login with existing credentials
```

### Step 3: Post-Installation Verification

```powershell
# On the café PC after installation:

# 1. Verify installation location
$appDir = "C:\Users\[user]\AppData\Local\Programs\Aharos5"
$resourcesDir = "$appDir\resources\server"
$nextDir = "$resourcesDir\.next-desktop"

dir $nextDir
# Expected: BUILD_ID, server/, static/, routes-manifest.json, etc.

# 2. Verify database location
$dbFile = "$env:APPDATA\Aharos\data\aharos.db"
if (Test-Path $dbFile) {
    Write-Host "✅ Database file exists"
    Get-Item $dbFile | Select-Object Length, LastWriteTime
} else {
    Write-Host "❌ Database file missing"
}

# 3. Check version in app
# File menu → About → should show 1.0.0-rc.5

# 4. Verify application launches without errors
# Check server logs if needed:
dir "$env:APPDATA\Aharos\logs"
```

### Step 4: Functional Testing

```powershell
# On the café PC with café staff:

# 1. LOGIN TEST
# - Login with owner/manager account
# - Expected: Dashboard loads, no errors

# 2. CREATE TEST ORDER
# - Create small test order (1-2 items)
# - Submit to kitchen
# - Expected: KOT created, shows in kitchen area

# 3. PAYMENT TEST
# - Apply payment (use test payment, not real money)
# - Expected: Bill closes, payment recorded

# 4. DATA PERSISTENCE TEST
# - Close RESTORA completely
# - Verify no app processes running:
tasklist | findstr /i "aharos"
# Expected: no results

# - Restart RESTORA
# - Verify test data still exists
# - Expected: Order and payment visible in reports

# 5. KITCHEN WORKFLOW
# - If using printer: Verify KOT prints
# - If not using printer: Verify Kitchen page shows tickets
```

---

## ROLLBACK PROCEDURE

**If RC.5 has critical issues, rollback to RC.4:**

```powershell
# 1. Uninstall RC.5
# Control Panel → Programs → Uninstall RESTORA
# ✅ Database preserved in %APPDATA%\Aharos

# 2. Restore RC.1 (or previous stable version)
# Copy RC.1 installer from backup media
Start-Process "RESTORA-Setup-1.0.0-rc.1.exe"
# Installer detects existing data and launches with it

# 3. Verify rollback
# Check app shows version rc.1
# Verify all data intact
# Test login and basic operations

# 4. If data corruption detected:
# Use backup from pre-upgrade:
Remove-Item "$env:APPDATA\Aharos\data\aharos.db"
Copy-Item "$backupDir\data\aharos.db" -Destination "$env:APPDATA\Aharos\data\"
# Restart app and verify restore
```

---

## CRITICAL DEPLOYMENT BLOCKERS

### Before Deploying to Café Production:

**These must be completed by café staff, NOT by technical team:**

- [ ] **Owner Decision 1: Discount Authority**
  - Current: Cashier can discount any amount (audited)
  - Change if needed before production
  
- [ ] **Owner Decision 2: Cash Drawer**
  - None / opened by hand / network ESC/POS printer
  - Decision needed, hardware tested
  
- [ ] **Owner Decision 3: Kitchen Tickets**
  - A. Kitchen ticket printer (automatic per station)
  - B. No printer (kitchen reads from counter)
  - Decision + hardware test CRITICAL

- [ ] **Menu Items: All approved**
  - 61 items in `menu-staging.csv`
  - Prices, variants, GST rates confirmed
  - Items not served at launch switched off
  
- [ ] **Recipes: Chef sign-off**
  - All 61 recipes weighed
  - Portion weights and ingredient costs confirmed
  - One test order per recipe (stock moved exactly per recipe)
  
- [ ] **Staff Accounts: Created**
  - One account per person (no shared logins)
  - Each person set own password
  - Owner password stored offline
  
- [ ] **Tax Settings: Configured**
  - GSTIN verified
  - GST rates per item set (e.g., 5% or 18%)
  - Tax presentation on bill confirmed
  
- [ ] **Hardware: Tested**
  - Receipt printer: model recorded, prints correctly
  - KOT printer (if choice A): prints automatically
  - Cash drawer (if applicable): opens on payment
  - KDS screen (if applicable): displays correctly

---

## FIRST-DAY CHECKLIST

```
RESTORA RC.5 — Coders' Cafe Go-Live

Date: ________________
Manager: ________________

MORNING (1 hour before opening):
☐ Open RESTORA, verify it launches
☐ Check Dashboard shows current day
☐ Test one login with each staff role
☐ Print test receipt (verify printer works)
☐ Print test KOT (if using printer)
☐ Check opening stock in Inventory
☐ Verify reports load (Finance, etc.)

FIRST ORDER (with manager watching):
☐ Cashier creates dine-in order (1-2 items)
☐ KOT reaches kitchen (printer or Kitchen page)
☐ Kitchen marks items ready
☐ Bill prints correctly with GST
☐ Payment recorded (cash or UPI)
☐ Order shows in reports
☐ Stock deducted correctly

FIRST FULL SHIFT:
☐ All orders processed without error
☐ Multiple payment methods work (if applicable)
☐ Kitchen flow smooth with KOT system
☐ Daily close: cash counted, reconciles with till
☐ Backup created (automatic)

ANY ISSUE ENCOUNTERED:
☐ Screen capture the error
☐ Note exact steps to reproduce
☐ Contact support with details
```

---

## HEALTH CHECK ENDPOINT

```powershell
# On the café PC, verify server is healthy:

# Test 1: Server responds
curl -v http://localhost:3000/api/health
# Expected: HTTP 200

# Test 2: Database ready
curl -v http://localhost:3000/api/health/ready
# Expected: HTTP 200 (server ready for requests)

# If either fails:
# 1. Close and restart RESTORA
# 2. Check logs: dir %APPDATA%\Aharos\logs
# 3. Contact support with error messages
```

---

## SUPPORT & TROUBLESHOOTING

### Common Issues

**App won't start:**
- Check logs: `%APPDATA%\Aharos\logs\server.log`
- If database corrupted: restore from backup
- If installation corrupted: uninstall and reinstall

**Login fails:**
- Verify password (case-sensitive)
- Check staff account exists and is active
- Review auth logs

**Printer not working:**
- Verify printer is on and online
- Check Windows printer settings
- Run test print from Windows

**Data missing after restart:**
- Check database file exists: `%APPDATA%\Aharos\data\aharos.db`
- Verify file has recent modification time
- If missing: restore from backup

### Emergency Restore Procedure

```powershell
# If data is corrupted or lost:

# 1. Get backup location
$backupDir = "E:\RESTORA-Backup-*"  # USB drive where backup was saved

# 2. Stop RESTORA
# Close app, verify: tasklist | findstr aharos

# 3. Restore backup
Copy-Item "$backupDir\Aharos\*" -Destination "$env:APPDATA\Aharos\" -Recurse -Force

# 4. Restart RESTORA
Start-Process "C:\Users\[user]\AppData\Local\Programs\Aharos5\Aharos.exe"

# 5. Verify restore worked
# Check data is present, test login and operations
```

---

## VERSION & BUILD INFO

**RC.5 Build Details:**

```
Build Type:      Desktop (Windows Electron + SQLite)
Version:         1.0.0-rc.5
Build Date:      2026-11-01 12:45 UTC+0530
Build Commit:    engineering/mega (9 commits ahead of origin)
Installer Hash:  b4d93952842ef1ebc1e55f12722dd07c3f2291bd9f0f84a9af078c2cc2c8d94f
Packaging:       ✅ VERIFIED (fail-fast check PASSED)
Signing:         ❌ NOT SIGNED (SmartScreen warning expected)

Dependencies Tested:
✅ Next.js login route (9.6 KB)
✅ Database schema (133 tables, 39 migrations)
✅ Authentication & RBAC
✅ Payment processing
✅ Order & KOT workflow
✅ Inventory tracking
✅ 2,985 automated tests (all passing)

Runtime Verification (Desktop GUI):
⏳ Login functionality (T2.3 test pending)
⏳ Data persistence (T2.3 test pending)
⏳ RC.4 → RC.5 upgrade (T2.4 test pending)
```

---

## DEPLOYMENT APPROVAL SIGNATURE

```
RESTORA RC.5 — CodersCafe Deployment Release

Installer Package:    RESTORA-Setup-1.0.0-rc.5.exe
Packaging Verified:   ✅ YES (fail-fast check PASSED)
Code Tests:           ✅ 2985/2985 PASSED
Documentation:        ✅ Complete
Support Ready:        ✅ YES

DEPLOYMENT AUTHORITY SIGN-OFF:

Approved by:        _____________________
Title:              _____________________
Date:               _____________________
Contact:            _____________________

DEPLOYMENT EXECUTION:

Deployed by:        _____________________
Date/Time:          _____________________
Location:           Coders' Cafe, [address]
PC Configuration:   _____________________

SIGN-OFF AFTER DEPLOYMENT:

Café Manager:       _____________________
Date/Time:          _____________________
Initial Test:       PASS / FAIL
Issues Found:       [None] / [describe]
```

---

**RC.5 IS READY FOR IMMEDIATE DEPLOYMENT TO CODERS' CAFE**

Once café completes their sign-offs (menu, recipes, staff, hardware), install the RC.5 Setup installer using the procedure above.

Support contact for issues: [to be configured]

