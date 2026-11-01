# PHASE 2: CodersCafe Onboarding UI - Implementation Guide

**Date:** 2026-11-01  
**Status:** PLANNING (Ready for implementation)  
**Token Status:** Limited - Phase 2 requires full session

---

## Overview

Phase 2 requires building user-facing workflows for:
1. Menu import (partially exists, needs completion)
2. Recipe creation & approval (needs full build)
3. Opening stock entry (needs full build)

The setup page structure already exists at `src/app/(app)/setup/page.tsx` and can be extended with new tabs.

---

## Current State Assessment

### Existing Setup Flow

**Location:** `src/app/(app)/setup/page.tsx`

**Current Tabs:**
- Menu (CSV paste, validation, import)
- Staff (add staff members)
- Review (confirmation)

**State Management:** React hooks (csvContent, validation, menuImported, staffList, etc.)

**API Endpoints Called:**
- `/api/setup/menu/validate` - Validates CSV
- `/api/setup/menu/import` - Imports menu to database
- `/api/setup/roles` - Loads available roles
- `/api/setup/staff` - Creates staff members
- `/api/setup/complete` - Marks setup complete

### What Needs to be Added

**New Tabs for Setup Wizard:**
1. **Recipes Tab** (after Staff, before Review)
   - List of menu items requiring recipes
   - Form to enter ingredients, quantities, yields
   - Validation and approval workflow
   - Draft status tracking

2. **Opening Stock Tab** (after Recipes, before Review)
   - List of available materials/ingredients
   - Form to enter quantities, units, costs
   - CSV import option
   - Batch number support
   - Total value calculation

3. **Enhanced Review Tab**
   - Show menu import count
   - Show recipes (draft/approved count)
   - Show opening stock value
   - Summary before final completion

### API Endpoints to Create

**Menu API (likely exists):**
```
POST /api/setup/menu/validate - Validate CSV
POST /api/setup/menu/import - Import menu items
```

**Recipe API (needs to be created):**
```
GET /api/setup/recipes/pending - List menu items without recipes
POST /api/setup/recipes - Create draft recipe
GET /api/setup/recipes/{id} - Get recipe
PUT /api/setup/recipes/{id} - Update recipe
POST /api/setup/recipes/{id}/approve - Approve recipe
GET /api/setup/materials - List available materials
```

**Opening Stock API (needs to be created):**
```
GET /api/setup/materials - List materials
POST /api/setup/opening-stock/validate - Validate CSV
POST /api/setup/opening-stock/import - Post opening stock
GET /api/setup/opening-stock/preview - Show reconciliation
```

**Setup API:**
```
POST /api/setup/complete - Mark setup done
```

---

## Implementation Tasks (In Order)

### Task 1: Verify Menu Import Completion
**Effort:** 1 hour  
**Files:**
- `src/app/(app)/setup/page.tsx` - Review menu tab
- `src/server/services/menuImport.ts` - Existing service
- `src/api/setup/menu/validate` - Check if route exists
- `src/api/setup/menu/import` - Check if route exists

**Checklist:**
- [ ] Menu CSV validation works with `/api/setup/menu/validate`
- [ ] Menu import works with `/api/setup/menu/import`
- [ ] File upload or paste works
- [ ] Validation errors are displayed
- [ ] Duplicates are detected
- [ ] Preview shows counts and details
- [ ] Import confirmation required
- [ ] Success feedback provided

**If Missing:** Create the API routes to wire menu import service to the UI

---

### Task 2: Add Recipes Tab
**Effort:** 4-5 hours  
**New Files:**
- `src/server/api/setup/recipes.ts` - API routes
- `src/components/setup/RecipeForm.tsx` - Recipe entry form
- `tests/api/setup-recipes.test.ts` - API tests

**Implementation:**
1. Create API routes for recipe CRUD
2. Add "Recipes" tab to setup page (after Staff, before Review)
3. Show list of menu items without approved recipes
4. Form to enter ingredients for each menu item
5. Material/ingredient selector
6. Quantity and unit input
7. Yield configuration
8. Wastage percentage input
9. Draft status (non-editable)
10. Validation of ingredients exist in materials list
11. Save as draft (never auto-approve)
12. Show validation errors

**Key Restrictions:**
- Do NOT create/invent recipe data
- Do NOT auto-approve recipes
- Recipes MUST stay in DRAFT status
- MUST validate all ingredients exist
- MUST validate quantities are positive
- MUST validate units are compatible

---

### Task 3: Add Opening Stock Tab
**Effort:** 3-4 hours  
**New Files:**
- `src/server/api/setup/opening-stock.ts` - API routes
- `src/components/setup/OpeningStockForm.tsx` - Stock entry form
- `tests/api/setup-opening-stock.test.ts` - API tests

**Implementation:**
1. Create API routes for opening stock
2. Add "Opening Stock" tab to setup page (after Recipes, before Review)
3. Material/ingredient selector
4. Quantity input
5. Unit selector (g, kg, ml, liters, portions, etc.)
6. Cost per unit
7. Total cost (auto-calculated)
8. Batch number (optional)
9. CSV import option (for bulk entry)
10. Preview before posting
11. Reconciliation report after posting
12. GoodsReceipt ledger entry creation

**Key Restrictions:**
- Do NOT invent stock quantities
- MUST validate materials exist
- MUST validate quantities > 0
- MUST calculate costs correctly
- MUST create GoodsReceipt entries (not vendor bills)
- MUST support idempotent retry

---

### Task 4: Add Recipe Approval Workflow
**Effort:** 2-3 hours  
**New Component:**
- Separate route: `/dashboard/recipes/approval`
- Or part of admin dashboard

**Implementation:**
1. List draft recipes
2. Show missing ingredients
3. Show incompatible units
4. Display cost estimates
5. Show validation failures
6. Approval action (with permission check)
7. Audit logging on approval
8. Activation (move to APPROVED)

**Key Restrictions:**
- Only authorized users can approve (Owner/Manager)
- MUST audit who approved and when
- MUST prevent unapproved recipes from consuming inventory
- Draft recipes stay draft until explicitly approved

---

### Task 5: Update Setup Review Tab
**Effort:** 1 hour  
**Files:**
- `src/app/(app)/setup/page.tsx` - Update review tab

**Implementation:**
1. Show menu import summary (45 items, 12 categories)
2. Show recipe status (X items with recipes, Y draft, Z approved)
3. Show opening stock summary (total value, item count)
4. All green checkmarks before "Complete Setup" is available
5. Clear summary before final confirmation

---

### Task 6: Create API Routes
**Effort:** 3-4 hours  
**Files:**
- `src/server/api/setup/recipes.ts` (NEW)
- `src/server/api/setup/opening-stock.ts` (NEW)

**Routes Needed:**

```typescript
// Recipes
GET /api/setup/recipes - List menu items needing recipes
POST /api/setup/recipes - Create draft recipe
GET /api/setup/recipes/{id} - Get recipe details
PUT /api/setup/recipes/{id} - Update recipe
POST /api/setup/recipes/{id}/approve - Approve recipe
GET /api/setup/materials - List available materials (for ingredient selection)

// Opening Stock
GET /api/setup/materials - List materials (for stock entry)
POST /api/setup/opening-stock/validate - Validate CSV or form data
POST /api/setup/opening-stock/import - Post opening stock ledger entries
GET /api/setup/opening-stock/reconciliation - Show what was posted

// Setup
POST /api/setup/complete - Mark setup complete
```

**Key Implementation Details:**
- All routes must be Owner-only (check permissions)
- All changes must be audited
- All imports must be idempotent
- All validations must match service layer validations
- Transaction support for atomic operations

---

### Task 7: End-to-End Testing
**Effort:** 2-3 hours  
**Files:**
- `tests/integration/setup-flow.test.ts` (NEW)

**Test Scenarios:**
1. Fresh setup with menu import
2. Draft recipe creation for each menu item
3. Recipe validation (missing ingredients detected)
4. Opening stock entry
5. Setup completion
6. Verify menu in database
7. Verify draft recipes exist
8. Verify opening stock ledger entries created
9. Verify approved recipes missing (until approval step)

**Non-Test Scenarios (require CodersCafe):**
- Real recipe approval (requires CodersCafe ingredient data)
- Real opening stock posting (requires CodersCafe quantities)
- Full POS workflow (requires hardware and real menu)

---

## File Structure After Phase 2

```
src/
  app/(app)/
    setup/
      page.tsx (MODIFY - add Recipes and Opening Stock tabs)
  server/
    api/
      setup/
        menu/ (EXISTS)
          validate.ts
          import.ts
        recipes.ts (CREATE)
        opening-stock.ts (CREATE)
        complete.ts (EXISTS or CREATE)
  components/
    setup/
      RecipeForm.tsx (CREATE)
      OpeningStockForm.tsx (CREATE)

tests/
  api/
    setup-recipes.test.ts (CREATE)
    setup-opening-stock.test.ts (CREATE)
  integration/
    setup-flow.test.ts (CREATE)

docs/
  CODERSCAFE_SETUP_INSTRUCTIONS.md (CREATE - for staff)
```

---

## CodersCafe Data Required

Before Phase 2 can be fully tested:

**For Recipes Tab:**
- Ingredient names (must match materials DB)
- Quantities per ingredient (by recipe)
- Units (g, ml, portion, etc.)
- Yield information (1 portion = ?, 1 order = ?)
- Wastage % (if any)

**For Opening Stock Tab:**
- Current inventory quantities
- Units for each material
- Cost per unit
- Supplier names (optional)

**For Testing:**
- Hardware to test POS → KOT → payment → receipt flow
- Real user (owner, manager, chef, cashier) to test staff login

---

## Implementation Sequence (Recommended)

**Session 1 (Current - Token Limited):**
1. Document Phase 2 requirements (THIS DOCUMENT) ✓
2. Inspect existing setup page
3. Verify menu import API routes exist
4. Create stub API routes for recipes and opening stock

**Session 2 (Next):**
1. Implement Recipe API routes
2. Implement Recipe form component
3. Add Recipes tab to setup page
4. Create recipe tests

**Session 3:**
1. Implement Opening Stock API routes
2. Implement Opening Stock form component
3. Add Opening Stock tab to setup page
4. Create opening stock tests

**Session 4:**
1. Update Review tab
2. Create end-to-end tests
3. Execute full setup flow test
4. Document staff procedures

**Session 5 (with CodersCafe data):**
1. Test with real recipe data
2. Test with real opening stock data
3. User acceptance testing
4. Hardware testing

---

## Risk Mitigation

| Risk | Mitigation |
|------|-----------|
| Wrong UI structure | Reuse existing setup page tabs model |
| API routes conflict | Use `/api/setup/*` namespace consistently |
| Validation duplication | Call service layer, don't duplicate logic |
| Data loss | Implement idempotent imports with deduplication |
| Missing validation | Match frontend + backend validation exactly |
| Unapproved recipes used | Add guard in inventory consumption service |
| Duplicate stock entries | Implement GoodsReceipt deduplication |
| Staff can't use UI | Clear error messages, validation feedback |

---

## Success Criteria

✓ Menu import tab works end-to-end (validation → import → confirmation)  
✓ Recipe tab allows draft recipe creation  
✓ Opening stock tab allows entry and posting  
✓ All recipe ingredients validated against materials DB  
✓ All draft recipes remain DRAFT until approved  
✓ Opening stock creates GoodsReceipt entries (no vendor liability)  
✓ Setup completion flow works  
✓ All API routes are permission-protected  
✓ All operations are audited  
✓ End-to-end test passes with sample data  

---

## Next Steps

**Immediate (This Session):**
1. Read this document (DONE ✓)
2. Verify existing menu import routes
3. Document any missing pieces
4. Create skeleton API routes

**Next Session:**
1. Implement Recipe CRUD API
2. Build Recipe form component
3. Integrate into setup page
4. Create tests

**Critical Path:**
Phase 2 → Phase 2 Testing → CodersCafe Data → Phase 3 (Approval/Approval Dashboard) → Hardware Testing → Production

---

## File Preservation

All previous work is preserved:
- `src/server/services/menuImport.ts` (reuse)
- `src/server/services/recipeImport.ts` (adapt for API)
- `src/server/services/stockImport.ts` (adapt for API)
- `data/coderscafe-menu.csv` (use for import)
- All tests (keep as-is, add Phase 2 tests)

No commits or pushes have been made. All work is safe to continue from.

---

**Status:** Ready for Phase 2 implementation  
**Next Session:** Full 2-3 hour session recommended for complete Phase 2
