/**
 * Code-health ratchet: counts of things that quietly weaken a codebase must not grow. The numbers below are the real
 * counts on 2026-11-28; lowering one when you remove a suppression is welcome, raising one needs a reason in review.
 *
 *  - lint or type suppressions in src (a suppression hides a problem instead of fixing it)
 *  - "as any" casts in src
 *  - TODO / FIXME / HACK notes in src (unfinished work should be a tracked task, not a comment)
 *  - hard-skipped tests (it.skip, test.skip, describe.skip). Conditional skips (skipIf, for example a test that only
 *    makes sense on one database engine) are allowed because they run somewhere.
 */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();

function walk(dir: string, exts: string[], out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, exts, out);
    else if (exts.some((e) => name.endsWith(e))) out.push(full);
  }
  return out;
}

function count(files: string[], re: RegExp): number {
  let n = 0;
  for (const f of files) for (const line of readFileSync(f, "utf8").split("\n")) if (re.test(line)) n++;
  return n;
}

const src = walk(join(root, "src"), [".ts", ".tsx"]);
// This file mentions the skip keywords in its own description, so it is not counted.
const tests = [...walk(join(root, "tests"), [".ts", ".tsx"]), ...walk(join(root, "e2e"), [".ts", ".tsx"])].filter((f) => !f.split("\\").join("/").endsWith("tests/ops/code-health.test.ts"));

describe("code health ratchet", () => {
  it("lint and type suppressions in src do not grow", () => {
    expect(count(src, /eslint-disable|@ts-ignore|@ts-expect-error/)).toBeLessThanOrEqual(15);
  });
  it("'as any' casts in src do not grow", () => {
    expect(count(src, /\bas any\b/)).toBeLessThanOrEqual(2);
  });
  it("TODO / FIXME / HACK notes in src do not grow", () => {
    expect(count(src, /\b(TODO|FIXME|HACK)\b/)).toBeLessThanOrEqual(1);
  });
  it("no test is hard-skipped (conditional skipIf is fine)", () => {
    expect(count(tests, /\b(it|test|describe)\.skip\b/)).toBe(0);
  });
});
