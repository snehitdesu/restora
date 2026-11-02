import path from "node:path";
import { describe, expect, it } from "vitest";
import { assertDisposableSqliteTarget } from "../../scripts/pin-accept-target";

const root = process.cwd();

describe("PIN acceptance database target", () => {
  it("allows a new sqlite file inside this worktree", () => {
    const file = path.join(root, "prisma", "pin-manual.db");
    expect(assertDisposableSqliteTarget(`file:${file}`, root)).toBe(file);
  });

  it("refuses the E-21 evidence database, dev.db, a postgres URL, and a path outside the worktree", () => {
    expect(() => assertDisposableSqliteTarget(`file:${path.join(root, "prisma", "pin-accept.db")}`, root)).toThrow(/pin-accept\.db/);
    expect(() => assertDisposableSqliteTarget(`file:${path.join(root, "prisma", "dev.db")}`, root)).toThrow(/dev\.db/);
    expect(() => assertDisposableSqliteTarget("postgresql://127.0.0.1/restora", root)).toThrow(/file:/);
    expect(() => assertDisposableSqliteTarget(`file:${path.resolve(root, "..", "elsewhere", "pin.db")}`, root)).toThrow(/outside this worktree/);
    // The installed app's database: refused on every OS (on Windows it is outside the worktree; elsewhere the
    // drive-letter path is not absolute, resolves inside the checkout and hits the protected-path rule).
    expect(() => assertDisposableSqliteTarget("file:C:/Program Files/Aharos/restora.db", root)).toThrow(/outside this worktree|protected application database/);
  });
});
