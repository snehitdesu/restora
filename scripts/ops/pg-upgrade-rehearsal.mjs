// Upgrade rehearsal of the pending PostgreSQL migrations on a DISPOSABLE database (Phase 1 B-08 preparation).
//
//   DATABASE_URL=postgresql://user:pass@host:5432/restora_upgrade_drill \
//   node scripts/ops/pg-upgrade-rehearsal.mjs --from 20261112100000_password_recovery [--json evidence.json]
//
//   1. refuses a database whose name lacks "drill" / "test" / "verify", or that already holds tables
//   2. applies the committed migrations UP TO AND INCLUDING --from (the state production is in), with
//      `prisma migrate deploy` against a temporary copy of the migrations folder
//   3. inserts synthetic rows (2 organizations, 3 outlets, orders, KOTs). No real data is involved.
//   4. records row counts (db-verify, expecting --from as the latest migration)
//   5. applies the pending migrations with the production command (`prisma migrate deploy` on prisma/postgres)
//   6. checks: every migration applied, db-verify passes (constraints validated, invariants), no pre-existing row
//      lost, the order_tokens KOT counter backfill equals each outlet's highest KOT number, new defaults filled
//   7. re-runs `migrate deploy` (must be a no-op) to prove restart behaviour
//
// This is a REPRESENTATIVE SYNTHETIC rehearsal. It does not replace the rehearsal on a restored copy of the production
// database (B-08 acceptance). Exit 0 only if every check passed. The URL is read from the environment, never printed.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { dbName, parseArgs, psql, redactUrl } from "./pg-common.mjs";
import { verifyDatabase } from "./db-verify.mjs";

const root = process.cwd();
const args = parseArgs(process.argv.slice(2));
const url = process.env.DATABASE_URL;
const from = args.from;
const results = [];
const timings = {};
let failed = false;

function check(name, ok, detail = "") {
  results.push({ name, ok: !!ok, detail });
  if (!ok) failed = true;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}

function prismaDeploy(schemaPath) {
  const r = spawnSync("npx", ["prisma", "migrate", "deploy", "--schema", schemaPath], {
    cwd: root,
    env: { ...process.env, DATABASE_URL: url },
    encoding: "utf8",
    shell: process.platform === "win32",
  });
  const out = redactUrl(`${r.stdout ?? ""}${r.stderr ?? ""}`);
  return { ok: r.status === 0, out };
}

async function timed(label, fn) {
  const t = performance.now();
  try {
    return await fn();
  } finally {
    timings[label] = Math.round(performance.now() - t);
  }
}

if (!url || !from) {
  console.error("usage: DATABASE_URL=postgresql://.../<name with drill|test|verify> node scripts/ops/pg-upgrade-rehearsal.mjs --from <migration> [--json out.json]");
  process.exit(2);
}
if (!/(drill|test|verify)/i.test(dbName(url))) {
  console.error(`refusing database "${dbName(url)}": its name must contain drill, test or verify (disposable databases only)`);
  process.exit(2);
}

const pgDir = path.join(root, "prisma", "postgres");
const schema = path.join(pgDir, "schema.prisma");
if (!fs.existsSync(schema)) {
  const g = spawnSync(process.execPath, [path.join(root, "scripts", "pg-schema.mjs")], { cwd: root, encoding: "utf8" });
  if (g.status !== 0) {
    console.error(`could not generate prisma/postgres/schema.prisma: ${g.stderr}`);
    process.exit(1);
  }
}
const all = fs.readdirSync(path.join(pgDir, "migrations")).filter((d) => fs.statSync(path.join(pgDir, "migrations", d)).isDirectory()).sort();
const cut = all.indexOf(from);
if (cut < 0) {
  console.error(`--from ${from} is not a committed PostgreSQL migration`);
  process.exit(2);
}
const applied = all.slice(0, cut + 1);
const pending = all.slice(cut + 1);
console.log(`committed migrations: ${all.length}; starting state: ${applied.length} (through ${from}); pending: ${pending.length}`);
pending.forEach((m) => console.log(`  pending: ${m}`));

try {
  // 1. Disposable and empty.
  const existing = await psql(url, `SELECT count(*) FROM pg_tables WHERE schemaname = 'public'`);
  check("target database is empty", Number(existing[0][0]) === 0, `${existing[0][0]} tables`);
  if (failed) throw new Error("target database is not empty: create a fresh one");
  const version = (await psql(url, "SHOW server_version"))[0][0];
  console.log(`server_version ${version}`);

  // 2. The production starting state, from a temporary copy holding only the applied migrations.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "restora-upgrade-"));
  fs.copyFileSync(schema, path.join(tmp, "schema.prisma"));
  fs.mkdirSync(path.join(tmp, "migrations"));
  fs.copyFileSync(path.join(pgDir, "migrations", "migration_lock.toml"), path.join(tmp, "migrations", "migration_lock.toml"));
  for (const m of applied) fs.cpSync(path.join(pgDir, "migrations", m), path.join(tmp, "migrations", m), { recursive: true });
  const base = await timed("deploy_starting_state_ms", () => prismaDeploy(path.join(tmp, "schema.prisma")));
  check(`starting state: ${applied.length} migrations applied`, base.ok, base.ok ? "" : base.out.slice(-1500));
  fs.rmSync(tmp, { recursive: true, force: true });
  if (!base.ok) throw new Error("could not build the starting state");

  // 3. Synthetic rows at the starting schema (only columns that exist there).
  await psql(url, `
    INSERT INTO "Organization" ("id","name","updatedAt") VALUES ('rh_org_a','Rehearsal Org A',now()),('rh_org_b','Rehearsal Org B',now());
    INSERT INTO "Outlet" ("id","organizationId","code","name","updatedAt") VALUES
      ('rh_out_a1','rh_org_a','RHA1','Rehearsal A1',now()),('rh_out_a2','rh_org_a','RHA2','Rehearsal A2',now()),('rh_out_b1','rh_org_b','RHB1','Rehearsal B1',now());
    INSERT INTO "Order" ("id","organizationId","outletId","updatedAt")
      SELECT 'rh_ord_' || o || '_' || g, org, o, now()
      FROM (VALUES ('rh_out_a1','rh_org_a'),('rh_out_a2','rh_org_a'),('rh_out_b1','rh_org_b')) v(o, org), generate_series(1, 25) g;
    INSERT INTO "Kot" ("id","organizationId","outletId","orderId","number","updatedAt")
      SELECT 'rh_kot_a1_' || g, 'rh_org_a', 'rh_out_a1', 'rh_ord_rh_out_a1_' || g, g * 3, now() FROM generate_series(1, 25) g;
    INSERT INTO "Kot" ("id","organizationId","outletId","orderId","number","updatedAt")
      SELECT 'rh_kot_b1_' || g, 'rh_org_b', 'rh_out_b1', 'rh_ord_rh_out_b1_' || g, 1000 + g, now() FROM generate_series(1, 7) g;
  `);
  const before = await verifyDatabase(url, { expectMigration: from });
  check("starting state passes db-verify", before.ok, before.problems.join("; "));

  // 5. The pending migrations, with the production command and schema.
  const up = await timed("deploy_pending_ms", () => prismaDeploy(path.join("prisma", "postgres", "schema.prisma")));
  check(`pending migrations applied (${pending.length})`, up.ok, up.ok ? "" : up.out.slice(-1500));
  if (!up.ok) throw new Error("migration failed");

  // 6. Checks.
  const rows = await psql(url, `SELECT migration_name, finished_at IS NOT NULL, rolled_back_at IS NULL FROM "_prisma_migrations" ORDER BY migration_name`);
  check("every committed migration recorded as finished", rows.length === all.length && rows.every((r) => r[1] === "t" && r[2] === "t"), `${rows.length}/${all.length}`);
  const after = await verifyDatabase(url, {});
  check("upgraded database passes db-verify (constraints validated, invariants, expected migration)", after.ok, after.problems.join("; "));
  const lost = Object.entries(before.info.tables).filter(([t, v]) => (after.info.tables[t]?.count ?? -1) < v.count);
  check("no pre-existing row lost", lost.length === 0, lost.map(([t]) => t).join(", "));
  const added = Object.keys(after.info.tables).filter((t) => !(t in before.info.tables));
  console.log(`new tables: ${added.join(", ")}`);
  const kot = await psql(url, `
    SELECT k."outletId", max(k."number"), s."lastNumber"
    FROM "Kot" k LEFT JOIN "InvoiceSequence" s ON s."outletId" = k."outletId" AND s."kind" = 'KOT' AND s."fiscalYear" = 'ALL'
    GROUP BY k."outletId", s."lastNumber" ORDER BY 1`);
  check("order_tokens: KOT counter seeded from each outlet's highest ticket", kot.length === 2 && kot.every((r) => r[1] === r[2]), kot.map((r) => `${r[0]} max=${r[1]} seq=${r[2]}`).join("; "));
  const noKot = await psql(url, `SELECT count(*) FROM "InvoiceSequence" WHERE "outletId" = 'rh_out_a2' AND "kind" = 'KOT'`);
  check("order_tokens: no KOT counter invented for an outlet without tickets", noKot[0][0] === "0");
  const defaults = await psql(url, `SELECT count(*) FROM "Outlet" WHERE "tokenMode" = 'CYCLIC' AND "tokenRangeMin" = 1 AND "tokenRangeMax" = 30`);
  check("cyclic_tokens: defaults filled on existing outlets", defaults[0][0] === "3", `${defaults[0][0]}/3`);
  const nulls = await psql(url, `SELECT count(*) FROM "Order" WHERE "token" IS NULL AND "tokenNo" IS NULL AND "activeTokenId" IS NULL`);
  check("existing orders keep no token (additive columns are NULL)", nulls[0][0] === "75", `${nulls[0][0]}/75`);
  const printer = await psql(url, `SELECT column_default FROM information_schema.columns WHERE table_name = 'Printer' AND column_name = 'kotDoubleSize'`);
  check("printer_profile: kotDoubleSize has its default", printer.length === 1 && printer[0][0] === "true");

  // 7. Restart behaviour: a second deploy is a no-op.
  const again = prismaDeploy(path.join("prisma", "postgres", "schema.prisma"));
  check("second migrate deploy is a no-op", again.ok && /No pending migrations/i.test(again.out));
} catch (e) {
  failed = true;
  console.error(`ERROR ${redactUrl(e?.message ?? e)}`);
}

const evidence = { at: new Date().toISOString(), from, ok: !failed, timings, results };
if (args.json) fs.writeFileSync(args.json, JSON.stringify(evidence, null, 2));
console.log(JSON.stringify({ timings }));
console.log(failed ? "UPGRADE REHEARSAL FAILED" : "UPGRADE REHEARSAL PASSED");
process.exit(failed ? 1 : 0);
