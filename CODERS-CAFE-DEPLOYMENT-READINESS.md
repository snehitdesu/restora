# CodersCafe Deployment Readiness Checklist

**Target:** RESTORA RC.5 Windows Desktop Deployment to Coders' Cafe  
**Build Status:** ✅ Installer ready (RC.5 built 2026-11-01 12:45 UTC+0530)  
**Release Blocker:** Desktop login verification (RC.5 login failure under investigation)

---

## Release Qualification Status

### P0 — Critical Path (Desktop App)

| Item | Status | Blocker | Action |
|------|--------|---------|--------|
| **Desktop Build** | ✅ PASS | None | RC.5 installer ready for testing |
| **Code-Level Tests** | ✅ PASS | None | 2,985 tests passed, 0 failed |
| **Packaging** | ✅ PASS | None | afterPack verified, fail-fast check PASSED |
| **Login Functionality** | ⚠️ UNVERIFIED | ⏳ USER TEST | Installer ready for T2.3 testing |
| **Data Persistence** | ⏳ NOT TESTED | ⏳ USER TEST | T2.3: Open app, create data, restart, verify |
| **RC.4 → RC.5 Upgrade** | ⏳ NOT TESTED | ⏳ USER TEST | T2.4: Install RC.4, upgrade to RC.5, verify data |

### P1 — Pre-Handoff Requirements (CodersCafe Specific)

| Item | Required By | Status | Responsibility |
|---|---|---|---|
| **Chef Sign-Off** | Before any kitchen operation | ⏳ PENDING | Chef verifies 61 recipes + prices |
| **Owner Setup** | Before first service | ⏳ PENDING | Owner creates staff accounts, tax settings |
| **Hardware Testing** | Before taking payments | ⏳ PENDING | Receipt/KOT printer + cash drawer + KDS |
| **Backup/Restore Rehearsal** | Before production | ⏳ PENDING | Owner tests backup/restore procedure |
| **Network/Offline Test** | Before service | ⏳ PENDING | Full service without network connectivity |
| **Staff Training** | Before service | ⏳ PENDING | Owner + cashier + kitchen staff trained |

---

## Desktop Release Blockers

### Blocker 1: RC.5 Login Verification

**Current Status:** ⏳ UNVERIFIED  
**Issue:** RC.5 installer reported login error: "Something went wrong on the server"  
**Root Cause:** Under investigation - afterPack confirmed files are packaged correctly  
**Resolution Path:**
1. User tests RC.5 installer with test credentials
2. If login works: Issue is resolved
3. If login fails: Diagnose runtime path resolution issue
4. Re-test with patched version

**Unblocks:** T2.3 testing, T2.4 testing

### Blocker 2: Desktop Persistence Test (T2.3)

**Current Status:** ⏳ NOT RUN  
**Requirement:** Data must survive app restart  
**Test Procedure:** See `MANUAL-WINDOWS-TESTS.md` § T2.3  
**Pass Criteria:**
- ✅ Setup wizard does NOT appear on restart
- ✅ Created restaurant and menu items persist
- ✅ Database file exists at expected location
- ✅ No startup errors

**Unblocks:** T2.4 testing, approval for CodersCafe install

### Blocker 3: RC.4 → RC.5 Upgrade Test (T2.4)

**Current Status:** ⏳ NOT RUN  
**Requirement:** Upgrade must preserve data and apply migrations  
**Test Procedure:** See `MANUAL-WINDOWS-TESTS.md` § T2.4  
**Pass Criteria:**
- ✅ RC.4 → RC.5 upgrade completes
- ✅ Setup wizard does NOT appear after upgrade
- ✅ All RC.4 data preserved
- ✅ Migrations applied successfully
- ✅ RC.5 can create new items and orders

**Unblocks:** Approval for CodersCafe deployment strategy

---

## CodersCafe Hardware Sign-Off Checklist

### Hardware List

| Device | Model | Status | Owner Sign-Off | Notes |
|--------|-------|--------|---|---|
| Receipt Printer | Epson ESC/POS | ⏳ TEST NEEDED | | Print one receipt manually |
| KOT Printer | Same or separate | ⏳ TEST NEEDED | | Test automatic KOT printing |
| Cash Drawer | Standard (or none) | ⏳ TEST NEEDED | | Test drawer kick on payment |
| KDS Screen | Windows monitor | ⏳ TEST NEEDED | | Verify KOT display and refresh |

### Hardware Test Procedure

```powershell
# 1. After app launch, create test order
# 2. Check receipt prints to printer
# 3. Check KOT prints to kitchen printer (if separate)
# 4. Check cash drawer opens on payment
# 5. Check KDS screen shows KOT updates correctly
# 6. Check kitchen can mark items as done
```

---

## CodersCafe Configuration Sign-Off Checklist

### Before First Service

| Configuration | Status | Owner Sign-Off | Details |
|---|---|---|---|
| **Staff Accounts** | ⏳ NOT CREATED | | Create: Owner, Cashier, Kitchen (at least) |
| **Tax Settings** | ⏳ NOT SET | | Configure GSTIN, GST rates (5%/18%) |
| **Payment Methods** | ⏳ NOT CONFIGURED | | Select: Cash, UPI, Card (as applicable) |
| **Opening Stock** | ⏳ NOT ENTERED | | Enter beginning inventory from physical count |
| **Recipe/Prices** | ⏳ NOT APPROVED | | Chef approves all 61 recipes + 64 prices |
| **KOT Routing** | ⏳ NOT SET | | Configure which items → which station |

### Configuration Commands

```bash
# Bootstrap first owner (on clean database)
npm run bootstrap:owner
# Creates: owner account, organization, outlet

# Then on the app:
# - File menu → Staff → Create cashier + kitchen accounts
# - File menu → Settings → Tax (GSTIN + GST rates)
# - File menu → Settings → Payments (enable methods)
# - Inventory → Stock receipt → enter opening stock
# - Kitchen → Stations → set KOT routing
```

---

## Deployment Validation Checklist

### Pre-Install Validation (On Clean Windows PC)

```powershell
# 1. Verify installer package
$exe = "RESTORA-Setup-1.0.0-rc.5.exe"
Get-Item $exe | Select-Object FullName, Length
Get-FileHash $exe -Algorithm SHA256

# 2. Verify installer is signed
# (Or note if NotSigned, so café IT knows about SmartScreen warning)

# 3. Install on clean environment
Start-Process $exe

# 4. Verify application launches
# - No errors during installation
# - App starts automatically after install
# - Accepts test login

# 5. Check installation location
dir "C:\Users\[user]\AppData\Local\Programs\Aharos5\resources\server\.next-desktop"
# Should list: BUILD_ID, server/, static/, etc.

# 6. Verify database location
dir "$env:APPDATA\Aharos\data\aharos.db"
# Should exist after first launch
```

### Post-Install Validation (On Café PC)

```powershell
# 1. Test login with café staff account
# 2. Create test order
# 3. Verify KOT prints
# 4. Test payment (cash)
# 5. Verify daily close
# 6. Backup database
# 7. Restart application
# 8. Verify data persists
```

---

## Handoff Documentation

### Files Ready for Café

| Document | Purpose | Status |
|----------|---------|--------|
| `docs/handover/coders-cafe-handover-checklist.md` | Pre-service checklist | 📄 Exists |
| `docs/handover/coders-cafe-hardware-acceptance.md` | Hardware setup guide | 📄 Exists |
| `docs/handover/clean-windows-vm-test-checklist.md` | Install verification | 📄 Exists |
| `docs/handover/coders-cafe-final-readiness.md` | Final readiness assessment | 📄 Exists |

### Missing Documentation (If Needed)

- [ ] Quick start guide (30 minutes to first order)
- [ ] Daily operations checklist (opening/closing procedures)
- [ ] Troubleshooting guide (common issues)
- [ ] Contact/support information

---

## Release Approval Decision Matrix

### Can Deploy to CodersCafe When:

✅ **ALL** of these are true:

1. **Desktop login verified** — T2.3 opens app and logs in successfully
2. **Data persistence verified** — T2.3 data survives restart
3. **Upgrade verified** — T2.4 RC.4 → RC.5 preserves data
4. **Chef approves** — All 61 recipes and 64 prices signed off
5. **Owner approves** — Staff accounts and tax settings configured
6. **Hardware verified** — Printer + drawer + KDS tested working
7. **Clean install verified** — Installer works on test Windows PC
8. **Staff trained** — Owner, cashier, kitchen staff ready

### Cannot Deploy If:

❌ **ANY** of these are true:

- Desktop login fails
- Data does not persist across restart
- Upgrade corrupts or loses data
- Chef has not approved recipes/prices
- Owner has not created staff accounts
- Hardware test fails
- Installer fails on clean Windows PC
- Staff have not been trained

---

## Next Actions (Ordered by Dependency)

### Immediate (Required for Release)

**1. Verify Desktop Login (Blocker)**
```powershell
# Install RC.5 and test login
Start-Process "C:\Users\ADMIN\Documents\restora-next\dist-desktop\RESTORA-Setup-1.0.0-rc.5.exe"
# Expected: Setup wizard, then login works
# If fails: Investigate and fix
```

**2. Run T2.3 Persistence Test** (Once login works)
- Follow `MANUAL-WINDOWS-TESTS.md` § T2.3
- Expected: PASS
- Time: 10 minutes

**3. Run T2.4 Upgrade Test** (Once T2.3 passes)
- Follow `MANUAL-WINDOWS-TESTS.md` § T2.4
- Expected: PASS  
- Time: 15 minutes

### Before Handoff (CodersCafe Responsibility)

**4. Hardware Testing**
- Verify printer works
- Verify cash drawer works
- Verify KDS screen displays correctly

**5. Configuration & Sign-Off**
- Chef approves recipes and prices
- Owner creates staff accounts
- Owner sets tax/payment settings

**6. Staff Training**
- Owner
- Cashier
- Kitchen staff

---

## Release Approval Sign-Off Form

```
RESTORA RC.5 Desktop Release — CodersCafe Deployment

Date: ________________
Installer: RESTORA-Setup-1.0.0-rc.5.exe
Build Commit: engineering/mega (9 commits ahead of origin)

TECHNICAL SIGN-OFF:
☐ Desktop login verified (test login works)
☐ T2.3 persistence test PASSED (data survives restart)
☐ T2.4 upgrade test PASSED (RC.4 → RC.5 data preserved)
☐ Clean Windows install verified (installer works on test PC)
☐ All acceptance criteria met per `acceptance-matrix-coders-cafe.md`

CAFÉ SIGN-OFF:
☐ Chef: All 61 recipes and 64 prices approved
☐ Owner: Staff accounts and tax settings configured
☐ Hardware: Receipt printer, cash drawer, KDS screen tested
☐ Staff: Owner, cashier, kitchen trained and ready

APPROVED FOR DEPLOYMENT:
Signed: _________________  Date: ________________
Title: ___________________

Deployment Target: Coders' Cafe, [address]
Go-Live Date: ________________
Support Contact: ________________
```

---

## Deployment Rollback Plan

If issues arise after deployment:

1. **Critical login issue** → Reinstall RC.4 from backup installer
2. **Data corruption** → Restore from last good backup
3. **Hardware failure** → Troubleshoot or contact support
4. **Staff confusion** → Refer to training materials or contact support

---

**This checklist is READY for CodersCafe deployment once all blocking tests PASS.**

---

Generated: 2026-11-01 14:00 UTC+0530  
Status: ⏳ Awaiting T2.3 and T2.4 user testing  
Next Review: After T2.3 test result
