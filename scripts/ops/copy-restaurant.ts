/**
 * One-time copy of a local RESTORA Desktop restaurant into an EMPTY hosted PostgreSQL database (Option A, 2026-11-23).
 *
 *   COPY_TARGET_DATABASE_URL=postgresql://user:pass@host:5432/db \
 *     npx tsx scripts/ops/copy-restaurant.ts --backup <file.db> [--write] [--accept-rounding] [--json evidence.json] [--debug]
 *
 * Run from the repository root. Without --write it only checks and reports (dry run).
 *
 * Input: a BACKUP FILE the Owner makes with "RESTORA → Back Up Now" and hands over. The live data folder is never read.
 * Rules, each checked before anything is written:
 *  1. the backup opens read-only and passes SQLite's integrity check;
 *  2. the target is at the SAME latest migration as the backup (otherwise: upgrade one side first);
 *  3. the target is EMPTY (no rows in any table but _prisma_migrations);
 *  4. every copied table has the same columns on both sides, of types the converter understands;
 *  5. no copied row points at a table that is not copied (sessions, terminals...: EXCLUDED_TABLES);
 *  6. no number has more decimals than its target column allows (SQLite has no limit, PostgreSQL money has 2), unless
 *     --accept-rounding is given: then each such value is rounded as PostgreSQL rounds and counted in the evidence.
 * Then, in ONE transaction: every table is inserted in reference order (same ids, same organization), the KOT number
 * sequence is moved past the copied KOTs, and every table is read back and compared with the backup (row count and a
 * SHA-256 checksum of the values). Any difference rolls the whole copy back.
 * The evidence file holds table names, counts and checksums only: no restaurant data.
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { DatabaseSync } from "node:sqlite";
import {
  EXCLUDED_TABLES, TRANSIENT_TARGET_TABLES, SUPPORTED_TYPES, decimalPlaces, normalizeForChecksum, roundToScale, orderSelfReferencing, planInsertOrder, redactUrl, tableChecksum, toPgParam,
  type ForeignKey, type SqliteValue,
} from "./copy-restaurant-lib";

type Row = Record<string, unknown>;
type PgLike = {
  $queryRawUnsafe<T = unknown>(sql: string, ...params: unknown[]): Promise<T>;
  $executeRawUnsafe(sql: string, ...params: unknown[]): Promise<number>;
};
type PgClient = PgLike & { $transaction<T>(fn: (tx: PgLike) => Promise<T>, opts?: { timeout?: number; maxWait?: number }): Promise<T>; $disconnect(): Promise<void> };

const MIGRATIONS = "_prisma_migrations";
const q = (name: string) => `"${name.replace(/"/g, '""')}"`;
const unquote = (name: string) => name.replace(/^"|"$/g, "").replace(/""/g, '"');

function args() {
  const a = process.argv.slice(2);
  const val = (flag: string) => {
    const i = a.indexOf(flag);
    return i >= 0 ? a[i + 1] : undefined;
  };
  const backup = val("--backup");
  if (!backup) throw new Error("Give the backup file: --backup <file.db>");
  return { backup: path.resolve(backup), write: a.includes("--write"), json: val("--json"), debug: a.includes("--debug"), acceptRounding: a.includes("--accept-rounding") };
}

/** A Prisma client for PostgreSQL generated next to the app's own (which stays SQLite), from the repository's schema. */
function postgresClient(root: string): new (o: unknown) => PgClient {
  execFileSync(process.execPath, [path.join(root, "scripts", "pg-schema.mjs")], { cwd: root, stdio: "pipe" });
  const outDir = path.join(root, "node_modules", ".restora-copy-pg-client");
  const schemaDir = `${outDir}-schema`;
  fs.mkdirSync(schemaDir, { recursive: true });
  const pgSchema = fs.readFileSync(path.join(root, "prisma", "postgres", "schema.prisma"), "utf8");
  const withOutput = pgSchema.replace(/generator client \{\s*provider\s*=\s*"prisma-client-js"\s*\}/, `generator client {\n  provider = "prisma-client-js"\n  output   = "${outDir.replace(/\\/g, "/")}"\n}`);
  if (withOutput === pgSchema) throw new Error("Could not set the generator output in the PostgreSQL schema");
  fs.writeFileSync(path.join(schemaDir, "schema.prisma"), withOutput);
  execFileSync(process.execPath, [path.join(root, "node_modules", "prisma", "build", "index.js"), "generate", "--schema", path.join(schemaDir, "schema.prisma")], { cwd: root, stdio: "pipe" });
  const req = createRequire(path.join(root, "package.json"));
  return (req(outDir) as { PrismaClient: new (o: unknown) => PgClient }).PrismaClient;
}

async function main() {
  const opt = args();
  const root = process.cwd();
  if (!fs.existsSync(path.join(root, "prisma", "schema.prisma")) || !fs.existsSync(path.join(root, "scripts", "pg-schema.mjs"))) throw new Error("Run this from the RESTORA repository root");
  const url = process.env.COPY_TARGET_DATABASE_URL;
  if (!url || !/^postgres(ql)?:\/\//.test(url)) throw new Error("Set COPY_TARGET_DATABASE_URL to the target PostgreSQL database");
  if (!fs.existsSync(opt.backup)) throw new Error(`Backup file not found: ${opt.backup}`);

  const report: Record<string, unknown> = { tool: "copy-restaurant", startedAt: new Date().toISOString(), backup: path.basename(opt.backup), target: redactUrl(url), mode: opt.write ? "write" : "dry-run" };
  const say = (s: string) => console.log(s);

  // ---------- 1. the backup ----------
  const src = new DatabaseSync(opt.backup, { readOnly: true });
  const integrity = (src.prepare("PRAGMA integrity_check").get() as { integrity_check: string }).integrity_check;
  if (integrity !== "ok") throw new Error(`The backup failed SQLite's integrity check: ${integrity}`);
  const srcTables = (src.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[]).map((r) => r.name);
  if (!srcTables.includes(MIGRATIONS)) throw new Error("This file is not a RESTORA database (no migration history)");
  const unfinished = src.prepare(`SELECT count(*) AS n FROM ${q(MIGRATIONS)} WHERE finished_at IS NULL OR rolled_back_at IS NOT NULL`).get() as { n: number };
  if (Number(unfinished.n) > 0) throw new Error("The backup has an unfinished or rolled-back migration");
  const srcLatest = (src.prepare(`SELECT max(migration_name) AS m FROM ${q(MIGRATIONS)}`).get() as { m: string }).m;
  const orgs = Number((src.prepare(`SELECT count(*) AS n FROM ${q("Organization")}`).get() as { n: number }).n);
  if (orgs < 1) throw new Error("The backup holds no restaurant (no organization)");
  say(`Backup: ${path.basename(opt.backup)} — integrity ok, ${orgs} organization(s), latest migration ${srcLatest}`);

  // ---------- 2. the target ----------
  const PrismaPg = postgresClient(root);
  const pg = new PrismaPg({ datasources: { db: { url } } });
  try {
    say(`Target: ${redactUrl(url)}`);
    const pgTables = (await pg.$queryRawUnsafe<{ t: string }[]>(`SELECT table_name AS t FROM information_schema.tables WHERE table_schema = current_schema() AND table_type = 'BASE TABLE'`)).map((r) => r.t);
    if (!pgTables.includes(MIGRATIONS)) throw new Error("The target has no migration history: run the production migration first (npm run db:pg:deploy)");
    const [{ m: pgLatest }] = await pg.$queryRawUnsafe<{ m: string | null }[]>(`SELECT max(migration_name) AS m FROM ${q(MIGRATIONS)} WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`);
    if (pgLatest !== srcLatest) throw new Error(`Migration mismatch: backup ${srcLatest}, target ${pgLatest}. Bring both to the same RESTORA version first`);
    const busy: string[] = [];
    for (const t of pgTables) {
      if (t === MIGRATIONS || TRANSIENT_TARGET_TABLES.has(t)) continue;
      const [{ x }] = await pg.$queryRawUnsafe<{ x: boolean }[]>(`SELECT EXISTS (SELECT 1 FROM ${q(t)}) AS x`);
      if (x) busy.push(t);
    }
    if (busy.length) throw new Error(`The target is not empty (rows in ${busy.slice(0, 8).join(", ")}${busy.length > 8 ? "…" : ""}). The copy only fills an empty database`);
    say(`Target: same migration (${pgLatest}), empty (rate-limit counters ignored)`);

    // ---------- 3. what to copy ----------
    const cols = await pg.$queryRawUnsafe<{ t: string; c: string; udt: string; n: number; nul: string; sc: number | null }[]>(
      `SELECT table_name AS t, column_name AS c, udt_name AS udt, ordinal_position AS n, is_nullable AS nul, numeric_scale AS sc FROM information_schema.columns WHERE table_schema = current_schema() ORDER BY table_name, ordinal_position`,
    );
    const pgCols = new Map<string, { c: string; udt: string }[]>();
    const scaleOf = new Map<string, number>();
    const nullable = new Set<string>();
    for (const r of cols) {
      if (!pgCols.has(r.t)) pgCols.set(r.t, []);
      pgCols.get(r.t)!.push({ c: r.c, udt: r.udt });
      if (r.nul === "YES") nullable.add(`${r.t}.${r.c}`);
      if (r.udt === "numeric" && r.sc !== null && r.sc !== undefined) scaleOf.set(`${r.t}.${r.c}`, Number(r.sc));
    }
    const fkRows = await pg.$queryRawUnsafe<{ tbl: string; ref: string; cols: string[] }[]>(
      `SELECT c.conrelid::regclass::text AS tbl, c.confrelid::regclass::text AS ref,
              (SELECT array_agg(a.attname ORDER BY k.ord) FROM unnest(c.conkey) WITH ORDINALITY AS k(num, ord) JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.num) AS cols
         FROM pg_constraint c WHERE c.contype = 'f' AND c.connamespace = current_schema()::regnamespace`,
    );
    const fks: ForeignKey[] = fkRows.map((r) => ({ table: unquote(r.tbl), refTable: unquote(r.ref), columns: r.cols }));
    const pkRows = await pg.$queryRawUnsafe<{ tbl: string; cols: string[] }[]>(
      `SELECT c.conrelid::regclass::text AS tbl, (SELECT array_agg(a.attname) FROM unnest(c.conkey) k JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k) AS cols
         FROM pg_constraint c WHERE c.contype = 'p' AND c.connamespace = current_schema()::regnamespace`,
    );
    const pk = new Map(pkRows.map((r) => [unquote(r.tbl), r.cols]));

    const desktopOnly = srcTables.filter((t) => t !== MIGRATIONS && !pgTables.includes(t));
    const excluded = srcTables.filter((t) => t in EXCLUDED_TABLES);
    const copy = srcTables.filter((t) => t !== MIGRATIONS && pgTables.includes(t) && !(t in EXCLUDED_TABLES));
    const count = (t: string) => Number((src.prepare(`SELECT count(*) AS n FROM ${q(t)}`).get() as { n: number }).n);

    for (const t of copy) {
      const s = (src.prepare(`PRAGMA table_info(${q(t)})`).all() as { name: string }[]).map((r) => r.name).sort();
      const p = (pgCols.get(t) ?? []).map((r) => r.c).sort();
      if (JSON.stringify(s) !== JSON.stringify(p)) throw new Error(`Columns differ for ${t}: backup [${s.join(", ")}], target [${p.join(", ")}]`);
      const bad = (pgCols.get(t) ?? []).filter((r) => !SUPPORTED_TYPES.has(r.udt));
      if (bad.length) throw new Error(`${t} has column types the copy does not handle: ${bad.map((b) => `${b.c} ${b.udt}`).join(", ")}`);
    }
    for (const fk of fks) {
      if (!copy.includes(fk.table) || copy.includes(fk.refTable) || fk.refTable === fk.table) continue;
      const where = fk.columns.map((c) => `${q(c)} IS NOT NULL`).join(" AND ");
      const n = Number((src.prepare(`SELECT count(*) AS n FROM ${q(fk.table)} WHERE ${where}`).get() as { n: number }).n);
      if (n > 0) throw new Error(`${n} row(s) of ${fk.table} point at ${fk.refTable}, which is not copied (${EXCLUDED_TABLES[fk.refTable] ?? "not in the target"})`);
    }
    // A cycle between tables is broken only through optional references, set after every table is in.
    const { order, deferred } = planInsertOrder(copy, fks, (fk) => fk.columns.every((c) => nullable.has(`${fk.table}.${c}`)));
    if (deferred.length) say(`Cycle broken through optional reference(s): ${deferred.map((f) => `${f.table}.${f.columns.join("+")}`).join(", ")} (set after the inserts)`);

    // ---------- 4. read and convert ----------
    type Update = { table: string; pkCols: string[]; pkVals: (string | null)[]; setCols: string[]; setVals: (string | null)[] };
    const plan: { table: string; rows: number; checksum: string; columns: { c: string; udt: string }[]; values: (string | null)[][]; insertValues: (string | null)[][] }[] = [];
    const updates: Update[] = [];
    const rounding = new Map<string, { column: string; scale: number; values: number; maxDecimals: number }>();
    for (const t of order) {
      const columns = pgCols.get(t)!;
      let rows = src.prepare(`SELECT * FROM ${q(t)}`).all() as Record<string, SqliteValue>[];
      const self = fks.filter((f) => f.table === t && f.refTable === t);
      const idCol = (pk.get(t) ?? [])[0];
      if (self.length && idCol) {
        const parentCols = self.flatMap((f) => f.columns);
        rows = orderSelfReferencing(rows, (r) => String(r[idCol]), (r) => parentCols.map((c) => (r[c] === null ? null : String(r[c]))));
      }
      const values = rows.map((r) => columns.map(({ c, udt }) => {
        const v = toPgParam(r[c] ?? null, udt);
        const scale = scaleOf.get(`${t}.${c}`);
        if (v === null || scale === undefined || decimalPlaces(v) <= scale) return v;
        const key = `${t}.${c}`;
        const e = rounding.get(key) ?? { column: key, scale, values: 0, maxDecimals: 0 };
        e.values += 1;
        e.maxDecimals = Math.max(e.maxDecimals, decimalPlaces(v));
        rounding.set(key, e);
        return roundToScale(v, scale);
      }));
      const checksum = tableChecksum(columns.map((x) => x.c), values.map((v) => v.map((x, i) => normalizeForChecksum(x, columns[i].udt))));
      // Deferred references: inserted empty, set after every table is in (the checksum is of the original values).
      const later = deferred.filter((f) => f.table === t).flatMap((f) => f.columns);
      const laterIdx = later.map((c) => columns.findIndex((x) => x.c === c));
      const pkCols = pk.get(t) ?? [];
      if (later.length && !pkCols.length) throw new Error(`${t} has no primary key, so its deferred reference cannot be set`);
      const insertValues = values.map((v) => {
        if (!later.length || laterIdx.every((i) => v[i] === null)) return v;
        updates.push({ table: t, pkCols, pkVals: pkCols.map((c) => v[columns.findIndex((x) => x.c === c)]), setCols: later, setVals: laterIdx.map((i) => v[i]) });
        return v.map((x, i) => (laterIdx.includes(i) ? null : x));
      });
      plan.push({ table: t, rows: rows.length, checksum, columns, values, insertValues });
    }
    const total = plan.reduce((n, p) => n + p.rows, 0);
    report.tables = plan.map((p) => ({ table: p.table, rows: p.rows, checksum: p.checksum }));
    report.notCopied = [
      ...excluded.map((t) => ({ table: t, rows: count(t), reason: EXCLUDED_TABLES[t] })),
      ...desktopOnly.map((t) => ({ table: t, rows: count(t), reason: "desktop edition only (not in the hosted database)" })),
    ];
    report.rounding = [...rounding.values()];
    say(`Plan: ${plan.length} tables, ${total} rows to copy`);
    for (const r of rounding.values()) say(`  more decimals than allowed: ${r.column} — ${r.values} value(s) with up to ${r.maxDecimals} decimals; the target keeps ${r.scale}`);
    if (rounding.size && !opt.acceptRounding) {
      const msg = "Some numbers have more decimals than the target allows. Check them in the restaurant, then run again with --accept-rounding to round them as PostgreSQL does";
      if (opt.write) throw new Error(msg);
      say(`  ${msg}.`);
    }
    for (const n of report.notCopied as { table: string; rows: number; reason: string }[]) if (n.rows) say(`  not copied: ${n.table} (${n.rows} rows) — ${n.reason}`);

    if (!opt.write) {
      say("Dry run: nothing was written. Add --write to copy.");
      report.result = "dry-run ok";
      return;
    }

    // ---------- 5. copy, verify, commit (one transaction) ----------
    const started = Date.now();
    await pg.$transaction(
      async (tx) => {
        for (const p of plan) {
          if (!p.rows) continue;
          const width = p.columns.length;
          const perBatch = Math.max(1, Math.min(500, Math.floor(30_000 / width)));
          const colList = p.columns.map((c) => q(c.c)).join(", ");
          for (let i = 0; i < p.insertValues.length; i += perBatch) {
            const batch = p.insertValues.slice(i, i + perBatch);
            const params: (string | null)[] = [];
            const tuples = batch.map((row) => `(${row.map((v, j) => { params.push(v); return `$${params.length}::${p.columns[j].udt}`; }).join(", ")})`);
            await tx.$executeRawUnsafe(`INSERT INTO ${q(p.table)} (${colList}) VALUES ${tuples.join(", ")}`, ...params);
          }
        }
        // Deferred optional references, now that every row they point at exists.
        for (const u of updates) {
          const udtOf = (c: string) => pgCols.get(u.table)!.find((x) => x.c === c)!.udt;
          const params: (string | null)[] = [];
          const set = u.setCols.map((c, i) => { params.push(u.setVals[i]); return `${q(c)} = $${params.length}::${udtOf(c)}`; }).join(", ");
          const where = u.pkCols.map((c, i) => { params.push(u.pkVals[i]); return `${q(c)} = $${params.length}::${udtOf(c)}`; }).join(" AND ");
          const n = await tx.$executeRawUnsafe(`UPDATE ${q(u.table)} SET ${set} WHERE ${where}`, ...params);
          if (n !== 1) throw new Error(`Setting the deferred reference of one ${u.table} row changed ${n} rows. Nothing was kept`);
        }
        // KOT numbers continue after the copied ones (the sequence exists on PostgreSQL only).
        const [{ seq }] = await tx.$queryRawUnsafe<{ seq: boolean }[]>(`SELECT EXISTS (SELECT 1 FROM pg_class WHERE relkind = 'S' AND relname = 'kot_number_seq') AS seq`);
        if (seq) await tx.$queryRawUnsafe(`SELECT setval('"kot_number_seq"', GREATEST(COALESCE((SELECT MAX("number") FROM "Kot"), 0), 1))`);
        // Read every table back and compare with the backup before committing.
        for (const p of plan) {
          const back = await tx.$queryRawUnsafe<Row[]>(`SELECT ${p.columns.map((c) => q(c.c)).join(", ")} FROM ${q(p.table)}`);
          const sum = tableChecksum(p.columns.map((x) => x.c), back.map((r) => p.columns.map(({ c, udt }) => normalizeForChecksum(r[c], udt))));
          if (back.length !== p.rows || sum !== p.checksum) {
            // Which columns differ (names only; values only on the operator's screen with --debug).
            const fromBackup = p.columns.map((_, i) => p.values.map((v) => normalizeForChecksum(v[i], p.columns[i].udt)).map(String).sort());
            const fromTarget = p.columns.map(({ c, udt }) => back.map((r) => normalizeForChecksum(r[c], udt)).map(String).sort());
            const differ = p.columns.filter((_, i) => JSON.stringify(fromBackup[i]) !== JSON.stringify(fromTarget[i]));
            for (const col of differ) {
              const i = p.columns.indexOf(col);
              const k = fromBackup[i].findIndex((x, j) => x !== fromTarget[i][j]);
              say(`  differs: ${p.table}.${col.c} (${col.udt})${opt.debug ? `: backup ${fromBackup[i][k]} / target ${fromTarget[i][k]}` : ""}`);
            }
            throw new Error(`Verification failed for ${p.table}: backup ${p.rows} rows, target ${back.length}; columns differ: ${differ.map((x) => x.c).join(", ") || "none (row combination)"}. Nothing was kept`);
          }
        }
      },
      { timeout: 30 * 60_000, maxWait: 60_000 },
    );
    report.result = "copied and verified";
    report.seconds = Math.round((Date.now() - started) / 1000);
    say(`Copied ${total} rows in ${report.seconds} s; every table verified (count and checksum). Committed.`);
  } finally {
    await pg.$disconnect();
    src.close();
    report.finishedAt = new Date().toISOString();
    if (opt.json) fs.writeFileSync(opt.json, JSON.stringify(report, null, 2));
  }
}

main().catch((e) => {
  console.error(`STOPPED: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
