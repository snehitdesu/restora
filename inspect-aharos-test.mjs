import Database from 'better-sqlite3';

const db = new Database('C:/Users/ADMIN/AppData/Roaming/Aharos-Test/data/aharos.db');

console.log('=== Aharos-Test Database Inspection ===\n');

// Check _prisma_migrations columns
const mig_schema = db.prepare("PRAGMA table_info(_prisma_migrations)").all();
console.log('_prisma_migrations columns:');
mig_schema.forEach(col => console.log(`  ${col.name}: ${col.type}`));

// Count migrations
const mig_count = db.prepare("SELECT COUNT(*) as cnt FROM _prisma_migrations").get();
console.log(`\nTotal migrations: ${mig_count.cnt}`);

// Show latest migrations
const migs = db.prepare("SELECT id FROM _prisma_migrations ORDER BY ROWID DESC LIMIT 5").all();
console.log('\nLatest 5 migrations:');
migs.forEach((m, i) => {
  console.log(`  ${i+1}. ${m.id}`);
});

// Count tables
const tables = db.prepare("SELECT COUNT(*) as cnt FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").get();
console.log(`\nTotal tables: ${tables.cnt}`);

// Check test data
const orgs = db.prepare("SELECT COUNT(*) as cnt FROM Organization").get();
const outlets = db.prepare("SELECT COUNT(*) as cnt FROM Outlet").get();
const users = db.prepare("SELECT COUNT(*) as cnt FROM User").get();

console.log('\nTest data state:');
console.log(`  Organizations: ${orgs.cnt}`);
console.log(`  Outlets: ${outlets.cnt}`);
console.log(`  Users: ${users.cnt}`);

db.close();
