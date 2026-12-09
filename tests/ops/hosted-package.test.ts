/**
 * deploy/antideploy/build-upload.mjs, the hosted Prisma layout. Antideploy runs `npx prisma migrate deploy` when the
 * upload has a Prisma migrations folder and `npx prisma db push` when it has none, so the upload must carry the
 * conventional prisma/migrations holding exactly the committed PostgreSQL history; the SQLite schema ships unchanged and
 * the SQLite history never ships; prisma.config.ts is the hosted one. The repository itself keeps no Prisma config.
 * Builds the working tree into a temporary directory outside the repository; nothing is uploaded.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { build, CAFE_FILES, HOSTED_HISTORY, HOSTED_PG_SCHEMA, HOSTED_PRISMA_CONFIG, PG_HISTORY } from "../../deploy/antideploy/build-upload.mjs";
import { toPostgresSchema } from "../../scripts/pg-schema.mjs";

const root = process.cwd();
/**
 * SHA-256 of a text file as git stores it (LF). The builder stages from git trees, so staged files are LF; a Windows
 * checkout with core.autocrlf=true has CRLF in the working tree. (The builder itself compares against the git blobs.)
 */
const sha = (file: string) => createHash("sha256").update(fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n")).digest("hex");
const walk = (dir: string, base = dir): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name), base) : [path.relative(base, path.join(dir, e.name)).split(path.sep).join("/")]));
const migrationDirs = (dir: string) => fs.readdirSync(dir).filter((d) => /^\d{14}_/.test(d)).sort();

let out: string;
let stage: string;
let manifest: {
  files: number;
  topLevel: string[];
  checks: { problems: number };
  manifest: Array<{ path: string; sha256: string }>;
  hostedPrisma: Record<string, unknown>;
};

beforeAll(() => {
  out = fs.mkdtempSync(path.join(os.tmpdir(), "restora-upload-test-"));
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    expect(build(["--out", out, "--worktree"])).toBe(0);
  } finally {
    log.mockRestore();
  }
  stage = path.join(out, "stage");
  manifest = JSON.parse(fs.readFileSync(path.join(out, "upload-manifest.json"), "utf8"));
}, 300_000);
afterAll(() => fs.rmSync(out, { recursive: true, force: true }));

describe("the upload has the migrations folder Antideploy looks for", () => {
  it("prisma/migrations sits next to prisma/schema.prisma and holds migrations (so the platform runs migrate deploy)", () => {
    expect(fs.statSync(path.join(stage, "prisma", "schema.prisma")).isFile()).toBe(true);
    expect(fs.statSync(path.join(stage, "prisma", "migrations")).isDirectory()).toBe(true);
    const dirs = migrationDirs(path.join(stage, "prisma", "migrations"));
    expect(dirs.length).toBeGreaterThan(0);
    for (const d of dirs) expect(fs.existsSync(path.join(stage, "prisma", "migrations", d, "migration.sql")), d).toBe(true);
  });

  it("prisma/migrations is exactly the committed PostgreSQL history, file for file by SHA-256", () => {
    const source = path.join(root, ...PG_HISTORY.split("/"));
    const staged = path.join(stage, ...HOSTED_HISTORY.split("/"));
    const files = walk(source).sort();
    expect(walk(staged).sort()).toEqual(files);
    for (const f of files) expect(sha(path.join(staged, f)), f).toBe(sha(path.join(source, f)));
    expect(migrationDirs(staged)).toEqual(migrationDirs(source));
    expect(manifest.hostedPrisma).toMatchObject({
      migrations: "prisma/migrations",
      migrationCount: migrationDirs(source).length,
      filesVerifiedBySha256: files.length,
      newestMigration: migrationDirs(source).at(-1),
    });
  });

  it("the lock file says postgresql; the SQLite history and its lock never ship; there is one history in the image", () => {
    const lock = fs.readFileSync(path.join(stage, "prisma", "migrations", "migration_lock.toml"), "utf8");
    expect(lock).toMatch(/^provider = "postgresql"$/m);
    expect(lock).not.toMatch(/sqlite/);
    expect(fs.readFileSync(path.join(root, "prisma", "migrations", "migration_lock.toml"), "utf8")).toMatch(/provider = "sqlite"/);
    // The SQLite history has migrations of its own (desktop-only tables, SQLite rebuilds); none of them ships. Files the two
    // histories share by name are covered by the SHA-256 comparison with the PostgreSQL history above.
    const pgOnly = new Set(migrationDirs(path.join(root, ...PG_HISTORY.split("/"))));
    const sqliteOnly = migrationDirs(path.join(root, "prisma", "migrations")).filter((d) => !pgOnly.has(d));
    expect(sqliteOnly.length).toBeGreaterThan(0);
    for (const d of sqliteOnly) expect(fs.existsSync(path.join(stage, "prisma", "migrations", d)), `SQLite ${d} shipped`).toBe(false);
    expect(fs.existsSync(path.join(stage, ...PG_HISTORY.split("/")))).toBe(false);
  });
});

describe("schemas and config in the upload", () => {
  it("prisma/schema.prisma ships byte for byte (SQLite); prisma/postgres/schema.prisma is pg-schema.mjs's output", () => {
    expect(sha(path.join(stage, "prisma", "schema.prisma"))).toBe(sha(path.join(root, "prisma", "schema.prisma")));
    expect(fs.readFileSync(path.join(stage, "prisma", "schema.prisma"), "utf8")).toMatch(/provider\s*=\s*"sqlite"/);
    const pg = fs.readFileSync(path.join(stage, ...HOSTED_PG_SCHEMA.split("/")), "utf8");
    expect(pg).toBe(toPostgresSchema(fs.readFileSync(path.join(root, "prisma", "schema.prisma"), "utf8").replace(/\r\n/g, "\n")));
    expect(manifest.hostedPrisma).toMatchObject({ schema: "prisma/postgres/schema.prisma", sqliteSchemaSha256: sha(path.join(root, "prisma", "schema.prisma")) });
  });

  it("prisma.config.ts is the hosted config, and the scripts it loads ship unchanged", () => {
    expect(fs.readFileSync(path.join(stage, "prisma.config.ts"), "utf8")).toBe(HOSTED_PRISMA_CONFIG);
    expect(HOSTED_PRISMA_CONFIG).toMatch(/import \{ hostedPrismaConfig \} from "\.\/scripts\/hosted-prisma-config";/);
    for (const f of ["scripts/hosted-prisma-config.ts", "scripts/hosted-migrate.mjs", "scripts/pg-schema.mjs", "Dockerfile"]) {
      expect(sha(path.join(stage, ...f.split("/"))), f).toBe(sha(path.join(root, ...f.split("/"))));
    }
    expect(manifest.hostedPrisma).toMatchObject({ config: "prisma.config.ts" });
    expect(manifest.topLevel).toContain("prisma.config.ts");
  });

  it("the repository keeps no Prisma config of its own (development, tests and the desktop app stay on SQLite)", () => {
    for (const ext of ["ts", "js", "mjs", "cjs", "mts", "cts"]) {
      expect(fs.existsSync(path.join(root, `prisma.config.${ext}`)), `prisma.config.${ext}`).toBe(false);
      expect(fs.existsSync(path.join(root, ".config", `prisma.${ext}`)), `.config/prisma.${ext}`).toBe(false);
    }
  });
});

describe("what never ships", () => {
  it("no environment file, database, seed script or real café record; the builder found no problem", () => {
    expect(manifest.checks.problems).toBe(0);
    const files = manifest.manifest.map((m) => m.path);
    expect(files.length).toBe(manifest.files);
    expect(files.filter((f) => /(^|\/)\.env($|\.)/i.test(f))).toEqual([]);
    expect(files.filter((f) => /\.(db|db-journal|db-wal|db-shm|sqlite|sqlite3|dump)$/i.test(f))).toEqual([]);
    expect(files.filter((f) => /^prisma\/seed/i.test(f))).toEqual([]);
    expect(files.filter((f) => f.startsWith("prisma/coders-cafe/")).sort()).toEqual([...CAFE_FILES].sort());
    for (const f of CAFE_FILES) expect(fs.readFileSync(path.join(stage, ...f.split("/")), "utf8"), f).toMatch(/SYNTHETIC/);
  });

  it("every prisma/ file that src imports ships, and nothing shipped imports a real café file (the 2026-12-01 build failure)", () => {
    const shipped = new Set(manifest.manifest.map((m) => m.path));
    const missing: string[] = [];
    const wrongWay: string[] = [];
    const specifiers = (text: string) => [...text.matchAll(/(?:from\s+|import\(\s*)["']([^"']+)["']/g)].map((m) => m[1]);
    const exists = (rel: string) => [rel, `${rel}.ts`, `${rel}.tsx`, `${rel}.json`, `${rel}/index.ts`].some((c) => shipped.has(c));
    for (const f of walk(path.join(root, "src")).filter((p) => /\.(ts|tsx)$/.test(p))) {
      for (const spec of specifiers(fs.readFileSync(path.join(root, "src", f), "utf8"))) {
        if (!spec.startsWith(".")) continue;
        const rel = path.posix.normalize(path.posix.join("src", path.posix.dirname(f), spec));
        if (rel.startsWith("prisma/") && !exists(rel)) missing.push(`src/${f} -> ${rel}`);
      }
    }
    for (const f of [...shipped].filter((p) => p.startsWith("prisma/demo-cafe/"))) {
      for (const spec of specifiers(fs.readFileSync(path.join(stage, ...f.split("/")), "utf8"))) {
        if (!spec.startsWith(".")) continue;
        const rel = path.posix.normalize(path.posix.join(path.posix.dirname(f), spec));
        if (rel.startsWith("prisma/") && !exists(rel)) wrongWay.push(`${f} -> ${rel}`);
      }
    }
    expect(missing).toEqual([]);
    expect(wrongWay).toEqual([]);
  });
});
