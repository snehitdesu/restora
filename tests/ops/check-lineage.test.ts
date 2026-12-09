import { describe, expect, it, beforeAll, afterAll } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isAncestor, main } from "../../scripts/ops/check-lineage.mjs";

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", "-c", "commit.gpgsign=false", ...args], { cwd }).toString().trim();
let dir: string, a: string, onMain: string, onSide: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "lineage-"));
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "f.txt"), "1");
  git(dir, "add", "."); git(dir, "commit", "-q", "-m", "a");
  a = git(dir, "rev-parse", "HEAD");
  git(dir, "switch", "-q", "-c", "side");
  writeFileSync(join(dir, "g.txt"), "2");
  git(dir, "add", "."); git(dir, "commit", "-q", "-m", "side change");
  onSide = git(dir, "rev-parse", "HEAD");
  git(dir, "switch", "-q", "main");
  writeFileSync(join(dir, "h.txt"), "3");
  git(dir, "add", "."); git(dir, "commit", "-q", "-m", "main change");
  onMain = git(dir, "rev-parse", "HEAD");
});
afterAll(() => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* Windows may hold a lock; the temp folder is harmless */ } });

describe("release lineage guard", () => {
  it("accepts a branch that contains the live commit, including the commit itself", () => {
    expect(isAncestor(a, "HEAD", dir)).toBe(true);
    expect(isAncestor(onMain, "HEAD", dir)).toBe(true);
  });
  it("refuses a branch that does not contain it", () => {
    expect(isAncestor(onSide, "HEAD", dir)).toBe(false);
  });
  it("exit codes: 0 contains, 1 does not, 2 bad input or unknown commit", () => {
    expect(main([a], dir)).toBe(0);
    expect(main([onSide], dir)).toBe(1);
    expect(main([], dir)).toBe(2);
    expect(main(["not-a-sha"], dir)).toBe(2);
    expect(main(["0123456789abcdef"], dir)).toBe(2);
  });
});
