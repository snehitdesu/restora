/**
 * The hosted website is type-checked against the PostgreSQL client, which has no desktop-only tables
 * (scripts/pg-schema.mjs DESKTOP_ONLY_MODELS). Code under src/ must reach them only through `desktopSync(db)`
 * (src/server/sync/desktopDb.ts); a direct `db.syncOperation.find...` passes every desktop test and then fails the
 * hosted build (found on the rc.10 deploy of 2026-12-04, after the build had already been uploaded).
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();

function sources(dir: string, acc: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) sources(p, acc);
    else if (/\.tsx?$/.test(e.name)) acc.push(p);
  }
  return acc;
}

function desktopOnlyModels(): string[] {
  const src = fs.readFileSync(path.join(ROOT, "scripts/pg-schema.mjs"), "utf8");
  const list = /DESKTOP_ONLY_MODELS\s*=\s*\[([^\]]*)\]/.exec(src)?.[1] ?? "";
  return [...list.matchAll(/"(\w+)"/g)].map((m) => m[1][0].toLowerCase() + m[1].slice(1));
}

describe("desktop-only tables", () => {
  it("the list is read from the PostgreSQL schema generator and is not empty", () => {
    expect(desktopOnlyModels()).toEqual(expect.arrayContaining(["cloudLink", "cloudRecordMap", "syncOperation"]));
  });

  it("nothing under src/ uses their delegates directly: only through desktopSync(db)", () => {
    const names = desktopOnlyModels().join("|");
    const direct = new RegExp(String.raw`\w+\.(${names})\.(find\w*|create\w*|update\w*|delete\w*|upsert|count|aggregate|groupBy)\(`);
    const offenders: string[] = [];
    for (const f of sources(path.join(ROOT, "src"))) {
      if (f.endsWith(path.join("server", "sync", "desktopDb.ts"))) continue;
      fs.readFileSync(f, "utf8").split("\n").forEach((line, i) => {
        if (direct.test(line)) offenders.push(`${path.relative(ROOT, f)}:${i + 1}: ${line.trim().slice(0, 100)}`);
      });
    }
    expect(offenders).toEqual([]);
  });

  it("the guard really catches a direct use (and accepts the accessor)", () => {
    const direct = /\b\w+\.(syncOperation)\.(find\w*|create\w*|update\w*|count)\(/;
    expect(direct.test("await db.syncOperation.findMany({})")).toBe(true);
    expect(direct.test("await desktopSync(db).syncOperation.findMany({})")).toBe(false);
  });
});
