# RESTORA RC.5 — Manual Windows GUI Tests

**Purpose:** Verify desktop application functionality on actual Windows installation  
**Environment:** Windows 10/11 machine with display  
**Prerequisites:** RC.5 installer built and verified

---

## T2.3 — Desktop Persistence Verification

**Objective:** Verify that application data persists across application restart.

### Prerequisites

- Windows 10/11 machine with display
- RC.5 installer: `C:\Users\ADMIN\Documents\restora-next\dist-desktop\RESTORA-Setup-1.0.0-rc.5.exe`
- Isolated test database directory (NOT production)

### Setup

```powershell
# 1. Create clean isolated test environment
$testDir = "$env:APPDATA\Aharos-T23-Test"
Remove-Item -Path $testDir -Recurse -ErrorAction SilentlyContinue
New-Item -Path "$testDir\data" -ItemType Directory -Force
New-Item -Path "$testDir\logs" -ItemType Directory -Force

# 2. Record start time
Get-Date -Format "yyyy-MM-dd HH:mm:ss"
```

### Test Procedure

**Step 1: Launch Installer**
```powershell
Start-Process "C:\Users\ADMIN\Documents\restora-next\dist-desktop\RESTORA-Setup-1.0.0-rc.5.exe"
```

Wait for installer to complete (1-2 minutes)

**Step 2: Verify First-Launch Wizard**

Expected behavior:
- Application launches automatically after installation
- "New Restaurant" setup wizard appears
- No login screen (first-run path)

Actions:
1. Enter restaurant name: `T23-TEST`
2. Click "Create Owner"
3. Enter email: `t23-owner@test.local`
4. Enter password: `TestPass@123`
5. Click "Complete Setup"

**Step 3: Verify Dashboard Appearance**

Expected behavior:
- Setup wizard closes
- Dashboard appears
- Shows restaurant name "T23-TEST"
- Shows owner name and account info

Actions:
1. Create a test menu item:
   - Click "Menu"
   - Click "Add Item"
   - Name: `TestItem`
   - Price: `100`
   - Save
2. Verify menu item appears in menu list

**Step 4: Record Initial State**

```powershell
# Check database file
$dbFile = "$testDir\data\aharos.db"
if (Test-Path $dbFile) {
    Get-Item $dbFile | Select-Object FullName, Length, LastWriteTime
    Get-FileHash $dbFile -Algorithm SHA256 | Select-Object Hash
} else {
    Write-Host "ERROR: Database not found at $dbFile"
}

# Get database record count (requires SQL query tool or manual count via UI)
# For now, just verify file exists
```

**Step 5: Clean Shutdown**

Expected behavior:
- Application closes gracefully
- All processes terminate
- No error messages

Actions:
1. File menu → Exit (or close window)
2. Wait 2 seconds for shutdown to complete
3. Verify no RESTORA processes running:
   ```powershell
   tasklist | findstr /i RESTORA
   # Should return no results
   ```

**Step 6: Application Restart**

```powershell
Start-Process "C:\Users\ADMIN\Documents\restora-next\dist-desktop\RESTORA-Setup-1.0.0-rc.5.exe"
```

Wait 2 seconds for app to launch

**Step 7: Verify Persistence (CRITICAL CHECKS)**

Expected behavior:
- Setup wizard does NOT appear
- Dashboard appears immediately
- Restaurant "T23-TEST" is visible
- Menu item "TestItem" exists
- No errors in startup

Actions:
1. Verify dashboard shows "T23-TEST"
2. Verify menu contains "TestItem"
3. Click menu item to verify details (price should be 100)
4. Check server logs for errors:
   ```powershell
   # Logs typically at: $testDir\logs\server.log
   Get-Content "$testDir\logs\server.log" | Select-Object -Last 20
   ```

**Step 8: Final Verification**

```powershell
# Database verification
$dbFile = "$testDir\data\aharos.db"
Get-Item $dbFile | Select-Object FullName, Length, LastWriteTime
Get-FileHash $dbFile -Algorithm SHA256 | Select-Object Hash

# Compare with Step 4 hash - should be identical or newer
```

### Pass/Fail Criteria

**PASS Conditions:**
- ✅ Setup wizard does NOT appear on restart
- ✅ Dashboard loads immediately and shows "T23-TEST"
- ✅ Menu item "TestItem" exists and has correct price
- ✅ Database file exists and shows recent modification time
- ✅ No startup errors in server logs
- ✅ Application closes and restarts cleanly

**FAIL Conditions:**
- ❌ Setup wizard appears on restart (indicates data loss)
- ❌ Different restaurant name shown (indicates data corruption)
- ❌ Menu item is missing (indicates data loss)
- ❌ Database file doesn't exist or is much smaller
- ❌ Server shows errors like "Cannot find module" or database errors
- ❌ Application crashes on startup

### Result Recording

Document:
```
T2.3 Result: PASS / FAIL
Date: [date]
Test Restaurant: T23-TEST
Menu Items Created: 1 (TestItem, price 100)
Database Location: [path]
Database Size: [bytes]
Database Hash: [SHA256]
Server Errors: [none] / [description]
Notes: [any observations]
```

---

## T2.4 — RC.4 to RC.5 Upgrade Verification

**Objective:** Verify that upgrading from RC.4 to RC.5 preserves data and applies migrations successfully.

### Prerequisites

- T2.3 must be PASS (produces a test database with data)
- RC.4 installer: `C:\Users\ADMIN\Documents\restora-next\dist-desktop\RESTORA-Setup-1.0.0-rc.4.exe`
- RC.5 installer: `C:\Users\ADMIN\Documents\restora-next\dist-desktop\RESTORA-Setup-1.0.0-rc.5.exe`
- **Do NOT use the same test database as T2.3 - copy it**

### Setup

```powershell
# 1. Copy T2.3 database to upgrade test location
$t23Dir = "$env:APPDATA\Aharos-T23-Test"
$t24Dir = "$env:APPDATA\Aharos-T24-Upgrade"
Remove-Item -Path $t24Dir -Recurse -ErrorAction SilentlyContinue
Copy-Item -Path $t23Dir -Destination $t24Dir -Recurse

# 2. Record initial state
$initialDbFile = "$t24Dir\data\aharos.db"
Get-Item $initialDbFile | Select-Object FullName, Length, LastWriteTime
$initialHash = (Get-FileHash $initialDbFile -Algorithm SHA256).Hash
Write-Host "Initial DB Hash: $initialHash"
```

### Test Procedure

**Step 1: Verify RC.4 Baseline**

```powershell
# Check that copied database exists and is valid
$dbFile = "$t24Dir\data\aharos.db"
Get-Item $dbFile
```

**Step 2: Install RC.4 (Fresh)**

```powershell
# Install RC.4 in a fresh location
Start-Process "C:\Users\ADMIN\Documents\restora-next\dist-desktop\RESTORA-Setup-1.0.0-rc.4.exe"
```

Wait for installation to complete

**Step 3: Complete RC.4 Setup (if first-time)**

- If setup wizard appears:
  - Restaurant: `T24-UPGRADE-TEST`
  - Owner: `t24-owner@test.local` / `TestPass@123`
  - Create menu item: `UpgradeItem`, price `250`
  - Create test order: add item to cart, submit order
  - Note order count before upgrade

- If data already present (from copy):
  - Just verify dashboard loads
  - Note current restaurant name and item counts

**Step 4: Record RC.4 State**

```powershell
# Check server version
# Run in-app: Settings → About → should show v1.0.0-rc.4

# Document:
# - Restaurant name
# - Menu item count
# - Order count (if applicable)
# - Database size
# - Database modification time
```

**Step 5: Clean Shutdown of RC.4**

```powershell
# Close RC.4 app
# Verify no processes running
tasklist | findstr /i RESTORA
# Should return nothing
```

**Step 6: Install RC.5 Over RC.4**

```powershell
Start-Process "C:\Users\ADMIN\Documents\restora-next\dist-desktop\RESTORA-Setup-1.0.0-rc.5.exe"
```

Installer should:
- Detect existing RC.4 installation
- Present upgrade option
- Complete upgrade (1-2 minutes)

**Step 7: Launch RC.5**

Expected behavior:
- Application launches
- No setup wizard (data already exists)
- Dashboard appears
- No database version mismatch errors
- No migration errors

### Critical Verification Checks

**Step 8: Verify Data Preservation**

Actions:
1. Check that restaurant name is still `T24-UPGRADE-TEST`
2. Check that menu items still exist (count should match pre-upgrade)
3. Check that orders still exist (if created in Step 3)
4. Verify no data corruption (items have correct names and prices)

**Step 9: Verify Migrations Applied**

Actions:
1. Check application version: Settings → About (should show 1.0.0-rc.5)
2. Check server logs for migration messages:
   ```powershell
   Get-Content "$t24Dir\logs\server.log" | Select-String -Pattern "migration|upgrade|database" | Select-Object -Last 20
   ```
3. Verify no "database version mismatch" errors
4. Verify no "pending migration" messages

**Step 10: Test RC.5 New Functionality**

Actions:
1. Create new menu item: `RC5Test`, price `500`
2. Create new order with mixed items (RC.4 + RC.5)
3. Submit order and verify order calculation is correct
4. Verify KOT/invoice workflow works

**Step 11: Verify Database Integrity**

```powershell
$dbFile = "$t24Dir\data\aharos.db"
Get-Item $dbFile | Select-Object FullName, Length, LastWriteTime
$upgradeHash = (Get-FileHash $dbFile -Algorithm SHA256).Hash
Write-Host "Upgraded DB Hash: $upgradeHash"

# Size should be similar to pre-upgrade (data preserved)
# Hash will differ (migrations executed, new records possible)
```

**Step 12: Clean Shutdown and Restart**

```powershell
# Close RC.5
# Wait 2 seconds
# Relaunch RC.5

# Verify:
# - App launches without errors
# - All data still present
# - Version shows RC.5
```

### Pass/Fail Criteria

**PASS Conditions:**
- ✅ Installer detected RC.4 and offered upgrade
- ✅ Upgrade completed without errors
- ✅ RC.5 launched successfully
- ✅ Setup wizard did NOT appear (existing data preserved)
- ✅ Restaurant name unchanged
- ✅ All menu items from RC.4 still exist
- ✅ All orders from RC.4 still exist
- ✅ Database size indicates data preservation
- ✅ Migrations executed (version shows RC.5)
- ✅ No "database version mismatch" errors
- ✅ RC.5 can create new items and orders
- ✅ Can restart RC.5 cleanly

**FAIL Conditions:**
- ❌ Upgrade failed or crashed
- ❌ Setup wizard appeared after upgrade (data loss)
- ❌ Restaurant name changed or missing
- ❌ Menu items deleted or corrupted
- ❌ Orders deleted or corrupted
- ❌ Database version mismatch errors
- ❌ Pending migration messages
- ❌ Cannot create new items/orders in RC.5
- ❌ Application crashes on startup or during use

### Result Recording

Document:
```
T2.4 Result: PASS / FAIL
Date: [date]
RC.4 Test Restaurant: [name]
RC.4 Menu Items: [count]
RC.4 Orders: [count]
RC.4 Database Size: [bytes]
RC.5 Test Restaurant: [name]
RC.5 Menu Items: [count]
RC.5 Orders: [count]
RC.5 Database Size: [bytes]
Migrations Applied: [yes/no]
New Items Created in RC.5: [yes/no]
Server Errors: [none] / [description]
Notes: [any observations]
```

---

## Test Result Summary Template

```
RESTORA RC.5 Manual Windows Tests — Summary

Date: [date]
Tester: [name]
Windows Version: [e.g., Windows 11 22H2]
Display: [yes/no]

T2.3 Persistence Test: [PASS/FAIL/BLOCKED]
  Result: [description]
  Evidence: [database size, hash, etc.]
  
T2.4 Upgrade Test: [PASS/FAIL/BLOCKED]
  Result: [description]
  Evidence: [record counts, version, etc.]

Overall Status: [PASS/FAIL/BLOCKED]
Blockers: [if any]
Next Steps: [manual actions needed, if any]
```

---

**Note:** These tests require manual interaction with the GUI. They cannot be fully automated without a GUI automation framework. The procedures above are designed to be step-by-step, with specific checkpoints and observable behavior to verify.
