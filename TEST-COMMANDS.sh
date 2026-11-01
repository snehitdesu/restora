#!/bin/bash
# RESTORA RC.5 — Test Commands for Phase Verification

set -e

echo "=== RESTORA RC.5 TEST SUITE ==="
echo "Date: $(date)"
echo ""

# P0.3: Test Login in Fresh Installer
echo "### P0.3 — TEST LOGIN IN FRESH INSTALLER ###"
echo ""

echo "Running auth tests (covers login API route)..."
npm test -- tests/auth/auth.test.ts --run
AUTH_EXIT=$?

echo ""
echo "Auth Test Result: $([[ $AUTH_EXIT -eq 0 ]] && echo 'PASS' || echo 'FAIL')"
echo ""

# P1.1: Backup and Restore Tests
echo "### P1.1 — BACKUP AND RESTORE VERIFICATION ###"
echo ""

echo "Running backup tests..."
npm test -- tests/desktop/backup.test.ts --run
BACKUP_EXIT=$?

echo ""
echo "Backup Test Result: $([[ $BACKUP_EXIT -eq 0 ]] && echo 'PASS' || echo 'FAIL')"
echo ""

echo "Running backup schedule tests..."
npm test -- tests/desktop/backup-schedule.test.ts --run
BACKUP_SCHED_EXIT=$?

echo ""
echo "Backup Schedule Test Result: $([[ $BACKUP_SCHED_EXIT -eq 0 ]] && echo 'PASS' || echo 'FAIL')"
echo ""

echo "Running upgrade/restore tests..."
npm test -- tests/desktop/upgrade-restore.test.ts --run
UPGRADE_EXIT=$?

echo ""
echo "Upgrade/Restore Test Result: $([[ $UPGRADE_EXIT -eq 0 ]] && echo 'PASS' || echo 'FAIL')"
echo ""

# Summary
echo "=== TEST SUMMARY ==="
echo "Auth Tests:         $([[ $AUTH_EXIT -eq 0 ]] && echo '✅ PASS' || echo '❌ FAIL')"
echo "Backup Tests:       $([[ $BACKUP_EXIT -eq 0 ]] && echo '✅ PASS' || echo '❌ FAIL')"
echo "Backup Schedule:    $([[ $BACKUP_SCHED_EXIT -eq 0 ]] && echo '✅ PASS' || echo '❌ FAIL')"
echo "Upgrade/Restore:    $([[ $UPGRADE_EXIT -eq 0 ]] && echo '✅ PASS' || echo '❌ FAIL')"
echo ""

# Exit with failure if any test failed
[[ $AUTH_EXIT -eq 0 && $BACKUP_EXIT -eq 0 && $BACKUP_SCHED_EXIT -eq 0 && $UPGRADE_EXIT -eq 0 ]]
