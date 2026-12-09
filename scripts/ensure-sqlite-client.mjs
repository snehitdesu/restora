/**
 * npm test expects the SQLite Prisma client (prisma/schema.prisma).
 * A PostgreSQL-targeted build (VERCEL=1 or PRISMA_CLIENT=postgresql) leaves
 * a postgres client that rejects the file: test URL. Regenerate only then.
 *
 * Does not connect, migrate, or seed. npm run test:pg generates the
 * PostgreSQL client itself and calls vitest directly, so it skips this.
 */
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import fs from "node:fs";

const schemaPath = "node_modules/.prisma/client/schema.prisma";
// Worktrees can share one node_modules: a client generated from another checkout's schema has the right provider but
// the wrong fields, so the check compares the whole schema, not only the provider.
const strip = (text) => text.replace(/\/\/.*$/gm, "").replace(/\s+/g, " ").trim();
let current = "";
try {
  current = fs.readFileSync(schemaPath, "utf8");
} catch {
  current = "";
}
const provider = /datasource\s+db\s*\{[^}]*provider\s*=\s*"([^"]+)"/.exec(current)?.[1] ?? "";
if (provider === "sqlite" && strip(current) === strip(fs.readFileSync("prisma/schema.prisma", "utf8"))) process.exit(0);

const require = createRequire(import.meta.url);
const cli = require.resolve("prisma/build/index.js");
execFileSync(process.execPath, [cli, "generate"], { stdio: "inherit", env: process.env });
