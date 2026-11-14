/**
 * deploy/railway/stage-source.mjs: the Railway image is built only from a clean copy of the build context. The real
 * Coders' Cafe files are replaced by their synthetic stand-ins, and a context that still carries a real café value, an
 * environment file or a secret anywhere in the allow-list is refused. Works in temporary directories outside the
 * repository; nothing is built or deployed.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { stageSource, RAILWAY_INCLUDE } from "../../deploy/railway/stage-source.mjs";
import { CAFE_FILES, SYNTHETIC_DIR, realCafeMarkers } from "../../deploy/antideploy/build-upload.mjs";

const root = process.cwd();
let tmp: string;
let clean: ReturnType<typeof stageSource>;
const out1 = () => path.join(tmp, "out1");

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "railway-stage-"));
  clean = stageSource(root, out1());
}, 120_000);
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** A build context made of the clean stage plus the real café files and the stand-ins, as the repository has them. */
function contextWith(mutate: (dir: string) => void) {
  const ctx = fs.mkdtempSync(path.join(tmp, "ctx-"));
  fs.cpSync(out1(), ctx, { recursive: true });
  for (const f of CAFE_FILES) fs.copyFileSync(path.join(root, f), path.join(ctx, f));
  fs.cpSync(path.join(root, SYNTHETIC_DIR), path.join(ctx, SYNTHETIC_DIR), { recursive: true });
  mutate(ctx);
  return stageSource(ctx, path.join(ctx + "-out"));
}

describe("Railway build stage (stage-source.mjs)", () => {
  it("stages the repository with no problem, only the allow-list, and the synthetic stand-ins in place of the café files", () => {
    expect(clean.problems).toEqual([]);
    expect(clean.markers).toBeGreaterThan(50);
    for (const f of CAFE_FILES) {
      const staged = fs.readFileSync(path.join(out1(), f));
      expect(staged.equals(fs.readFileSync(path.join(root, SYNTHETIC_DIR, f)))).toBe(true);
      expect(staged.equals(fs.readFileSync(path.join(root, f)))).toBe(false);
    }
    const top = fs.readdirSync(out1()).sort();
    const allowedTop = new Set(RAILWAY_INCLUDE.map((p: string) => p.split("/")[0]));
    for (const t of top) expect(allowedTop.has(t)).toBe(true);
    expect(fs.existsSync(path.join(out1(), "deploy/antideploy"))).toBe(false);
    expect(fs.existsSync(path.join(out1(), "prisma/migrations"))).toBe(false); // the SQLite history never ships
    expect(fs.readdirSync(path.join(out1(), "prisma/postgres/migrations")).length).toBeGreaterThan(30);
  });

  it("refuses a context that carries a real café value in an allowed file, without printing the value", () => {
    const real = CAFE_FILES.map((f: string) => fs.readFileSync(path.join(root, f), "utf8"));
    const markers = realCafeMarkers({ menuTs: real[0], reviewTs: real[1], recipesJson: real[2] });
    const [value, kind] = [...markers.entries()].find(([, k]) => k === "GSTIN" || k === "supplier record")!;
    const r = contextWith((ctx) => fs.appendFileSync(path.join(ctx, "src/lib/leak.ts"), `export const x = ${JSON.stringify(value)};\n`));
    expect(r.problems).toContain(`src/lib/leak.ts: real café data (${kind})`);
    expect(r.problems.join("\n")).not.toContain(value);
  });

  it("refuses an environment file and a secret-looking value", () => {
    const r = contextWith((ctx) => {
      fs.writeFileSync(path.join(ctx, "src/.env"), "AUTH_SECRET=x\n");
      fs.writeFileSync(path.join(ctx, "src/lib/conn.ts"), 'export const u = "postgresql://app:Zq8vT2kLm9@db.example.com/x";\n');
    });
    expect(r.problems).toContain("src/.env: environment file must not be in the image");
    expect(r.problems).toContain("src/lib/conn.ts: contains a connection string with a password");
  });

  it("refuses a stand-in that is not marked SYNTHETIC", () => {
    const r = contextWith((ctx) => fs.writeFileSync(path.join(ctx, SYNTHETIC_DIR, CAFE_FILES[0]), "export const MENU = [];\n"));
    expect(r.problems).toContain(`${CAFE_FILES[0]}: stand-in is not marked SYNTHETIC`);
  });
});
