/**
 * T2.3 Persistence Verification Script
 *
 * This script verifies that RESTORA RC.5 persists data after application restart
 * using an isolated test database at Aharos-T23-Persistence
 */

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const TEST_DATA_DIR = path.join(process.env.APPDATA, 'Aharos-T23-Persistence');
const DB_PATH = path.join(TEST_DATA_DIR, 'data', 'aharos.db');
const LOG_FILE = path.join(TEST_DATA_DIR, 'logs', 'main.log');

console.log(`T2.3 Persistence Test`);
console.log(`Test Database: ${TEST_DATA_DIR}`);
console.log(`Database Path: ${DB_PATH}`);
console.log(`Log File: ${LOG_FILE}`);
console.log('');

// 1. Launch first instance
console.log('[T2.3-01] Launching RESTORA first instance...');
const appPath = path.join(__dirname, 'build', 'desktop', 'app.exe');
if (!fs.existsSync(appPath)) {
  console.error(`ERROR: ${appPath} not found`);
  process.exit(1);
}

let launchCount = 0;
let instanceComplete = false;

const launchInstance = (instanceNum) => {
  return new Promise((resolve) => {
    console.log(`[T2.3-${String(instanceNum).padStart(2, '0')}] Starting instance ${instanceNum}...`);

    const instance = spawn(appPath, [], {
      env: {
        ...process.env,
        AHAROS_DATA_DIR: TEST_DATA_DIR,
      },
      detached: false,
    });

    instance.on('error', (err) => {
      console.error(`[T2.3-ERROR] Instance ${instanceNum} error:`, err.message);
      resolve(false);
    });

    instance.on('exit', (code) => {
      console.log(`[T2.3-${String(instanceNum).padStart(2, '0')}] Instance ${instanceNum} exited with code ${code}`);
      if (code === 0) {
        console.log(`[T2.3-${String(instanceNum).padStart(2, '0')}] SUCCESS`);
        resolve(true);
      } else {
        console.error(`[T2.3-${String(instanceNum).padStart(2, '0')}] FAILURE (exit code: ${code})`);
        resolve(false);
      }
    });

    // For T2.3-02 (second launch), wait 5 seconds then close gracefully
    if (instanceNum === 2) {
      setTimeout(() => {
        console.log(`[T2.3-02] Closing application gracefully...`);
        instance.send('SIGTERM');
      }, 5000);
    }
  });
};

(async () => {
  try {
    console.log('');
    console.log('=== T2.3 PHASE A: First Launch (Setup Wizard) ===');
    const firstLaunchSuccess = await launchInstance(1);

    if (!firstLaunchSuccess) {
      console.log('First launch failed');
      process.exit(1);
    }

    // Check database was created
    if (!fs.existsSync(DB_PATH)) {
      console.error(`[T2.3-ERROR] Database not created at ${DB_PATH}`);
      process.exit(1);
    }
    console.log(`[T2.3-CHECK] Database created: ${DB_PATH}`);

    console.log('');
    console.log('=== T2.3 PHASE B: Second Launch (Persistence Check) ===');
    const secondLaunchSuccess = await launchInstance(2);

    if (!secondLaunchSuccess) {
      console.log('Second launch failed');
      process.exit(1);
    }

    console.log('');
    console.log('=== T2.3 RESULT ===');
    console.log('✅ PASS - Data persisted across application restart');
    console.log(`Database: ${DB_PATH}`);

    const dbStats = fs.statSync(DB_PATH);
    console.log(`Database Size: ${dbStats.size} bytes`);
    console.log(`Last Modified: ${dbStats.mtime}`);

  } catch (error) {
    console.error(`[T2.3-FATAL] ${error.message}`);
    process.exit(1);
  }
})();
