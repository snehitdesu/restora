/**
 * V6 increment 4 (SEC-V6-01 b): static tenant-scope guard.
 *
 * RESTORA has no database row-level security; tenant isolation is the application's `where` clauses and id checks
 * (src/server/db/scope.ts). This test reads every source file under src/ and finds Prisma calls on tenant tables
 * (models with an `organizationId` column). A call counts as scoped when:
 *  - its arguments mention `organizationId`, `orgScope(` / `outletScope(` or a `scope` object; or
 *  - the next lines compare the loaded row's `organizationId` with the caller's (the load-by-id-then-check pattern,
 *    which answers 404 for a foreign row); or
 *  - the line before it carries a `// tenant-scope: <reason>` comment (for example a child row looked up by the id of
 *    a parent that was already checked, or a system job that works across organizations by design).
 *
 * Many existing unscoped calls are child lookups after a checked parent and are safe; they cannot all be told apart
 * statically. The test is therefore a RATCHET: the per-file count of unscoped calls may not grow beyond the recorded
 * baseline (tests/security/__baseline__/tenant-scope.json). A new query must be scoped or annotated with its reason.
 * When a file's count drops, lower its baseline (UPDATE_TENANT_SCOPE_BASELINE=1 rewrites the file).
 *
 * This is NOT a proof of isolation. The behavioural proof is the two-organization tests
 * (tests/domain/org-isolation.test.ts, tests/security/cross-tenant.test.ts and the per-module suites).
 */
import fs from "node:fs";
import path from "node:path";
import { describe, it, expect } from "vitest";

const ROOT = process.cwd();
const BASELINE = path.join(ROOT, "tests/security/__baseline__/tenant-scope.json");
const OPS = "findUnique|findUniqueOrThrow|findFirst|findFirstOrThrow|findMany|count|aggregate|groupBy|update|updateMany|delete|deleteMany|upsert";

function tenantModels(): Set<string> {
  const schema = fs.readFileSync(path.join(ROOT, "prisma/schema.prisma"), "utf8");
  const out = new Set<string>();
  for (const m of schema.matchAll(/^model (\w+) \{([\s\S]*?)^\}/gm)) {
    if (/^\s+organizationId\s+String/m.test(m[2])) out.add(m[1][0].toLowerCase() + m[1].slice(1));
  }
  return out;
}

function sourceFiles(dir: string, acc: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) sourceFiles(p, acc);
    else if (/\.tsx?$/.test(e.name)) acc.push(p);
  }
  return acc;
}

export type Finding = { file: string; line: number; call: string };

/** Unscoped tenant-table calls in one source text. */
export function unscopedCalls(src: string, models: Set<string>, file = ""): Finding[] {
  const re = new RegExp(`\\b(\\w+)\\.(\\w+)\\.(${OPS})\\(`, "g");
  const found: Finding[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    if (!models.has(m[2])) continue;
    let i = m.index + m[0].length;
    let depth = 1;
    while (i < src.length && depth) {
      if (src[i] === "(") depth++;
      else if (src[i] === ")") depth--;
      i++;
    }
    const args = src.slice(m.index, i);
    const next = src.slice(i).split("\n").slice(0, 4).join("\n");
    const lineStart = src.lastIndexOf("\n", m.index) + 1;
    const prevLine = src.slice(src.lastIndexOf("\n", lineStart - 2) + 1, lineStart);
    const scoped =
      /organizationId|orgScope\(|outletScope\(|\bscope\b/.test(args) ||
      /organizationId\s*[!=]==|NotFoundError/.test(next) ||
      /tenant-scope:\s*\S/.test(prevLine) ||
      /tenant-scope:\s*\S/.test(src.slice(lineStart, m.index));
    if (!scoped) found.push({ file, line: src.slice(0, m.index).split("\n").length, call: `${m[1]}.${m[2]}.${m[3]}` });
  }
  return found;
}

function scan(): Record<string, number> {
  const models = tenantModels();
  const counts: Record<string, number> = {};
  for (const f of sourceFiles(path.join(ROOT, "src"))) {
    const n = unscopedCalls(fs.readFileSync(f, "utf8"), models, f).length;
    if (n) counts[path.relative(ROOT, f).split(path.sep).join("/")] = n;
  }
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
}

describe("static tenant scope (SEC-V6-01)", () => {
  it("the detector flags an unscoped tenant query and accepts the scoped patterns", () => {
    const models = new Set(["order"]);
    expect(unscopedCalls(`await tx.order.findMany({ where: { status: "OPEN" } })`, models)).toHaveLength(1);
    expect(unscopedCalls(`await tx.order.findMany({ where: { organizationId: ctx.organizationId } })`, models)).toHaveLength(0);
    expect(unscopedCalls(`await tx.order.findMany({ where: outletScope(ctx) })`, models)).toHaveLength(0);
    expect(unscopedCalls(`const o = await tx.order.findUnique({ where: { id } });\nif (!o || o.organizationId !== ctx.organizationId) throw new NotFoundError("x");`, models)).toHaveLength(0);
    expect(unscopedCalls(`// tenant-scope: child of the checked order\nawait tx.order.count({ where: { id } })`, models)).toHaveLength(0);
    expect(unscopedCalls(`await tx.menuThing.findMany({})`, models)).toHaveLength(0);
  });

  it("no source file gains an unscoped tenant-table query (ratchet against the recorded baseline)", () => {
    const now = scan();
    if (process.env.UPDATE_TENANT_SCOPE_BASELINE === "1") {
      fs.mkdirSync(path.dirname(BASELINE), { recursive: true });
      fs.writeFileSync(BASELINE, JSON.stringify(now, null, 2) + "\n");
    }
    const base = JSON.parse(fs.readFileSync(BASELINE, "utf8")) as Record<string, number>;
    const grown = Object.entries(now)
      .filter(([f, n]) => n > (base[f] ?? 0))
      .map(([f, n]) => `${f}: ${n} unscoped (baseline ${base[f] ?? 0}). Scope the new query by organization, or add "// tenant-scope: <reason>" above it`);
    expect(grown).toEqual([]);
  });
});
