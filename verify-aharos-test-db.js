#!/usr/bin/env node
/**
 * Verify Aharos-Test database initialization.
 * Read-only inspection of SQLite schema.
 */

const path = require("path");
const fs = require("fs");

async function verify() {
  const dbPath = "C:\\Users\\ADMIN\\AppData\\Roaming\\Aharos-Test\\data\\aharos.db";

  // Check if file exists
  if (!fs.existsSync(dbPath)) {
    console.error(`FAIL: Database file not found at ${dbPath}`);
    process.exit(1);
  }

  const stat = fs.statSync(dbPath);
  console.log(`File exists: ${dbPath}`);
  console.log(`File size: ${stat.size} bytes`);
  console.log(`Created: ${stat.birthtime}`);
  console.log("");

  // Try to connect with Prisma client
  try {
    // Override DATABASE_URL before importing Prisma client
    process.env.DATABASE_URL = `file:${dbPath}`;

    const { PrismaClient } = require("@prisma/client");
    const prisma = new PrismaClient({
      log: [],
      errorFormat: "minimal",
    });

    // Query sqlite_master for tables
    const tables = await prisma.$queryRaw`
      SELECT name FROM sqlite_master WHERE type='table' ORDER BY name;
    `;

    if (tables.length === 0) {
      console.log("WARN: No tables found in database (schema not initialized)");
      process.exit(2);
    }

    console.log("Tables in Aharos-Test database:");
    tables.forEach((t) => {
      console.log(`  ✓ ${t.name}`);
    });

    // Check for migrations table specifically
    const hasMigrations = tables.some((t) => t.name === "_prisma_migrations");
    console.log("");
    console.log(`Migrations table present: ${hasMigrations ? "YES" : "NO"}`);

    if (hasMigrations) {
      const migrations = await prisma.$queryRaw`
        SELECT migration_name, finished_at, rolled_back_at FROM _prisma_migrations ORDER BY migration_name;
      `;
      console.log(`Applied migrations: ${migrations.length}`);
      if (migrations.length > 0) {
        migrations.forEach((m) => {
          const status = m.finished_at
            ? `✓ finished`
            : m.rolled_back_at
              ? `✗ rolled back`
              : `⧖ pending/failed`;
          console.log(`  ${status}: ${m.migration_name}`);
        });
      }
    }

    await prisma.$disconnect();
    process.exit(0);
  } catch (err) {
    console.error(`ERROR: ${err.message}`);
    console.error(err.stack);
    process.exit(1);
  }
}

verify();
