/**
 * Hosted-build check (roadmap G-03): build an Antideploy upload exactly as the platform will, BEFORE it is uploaded.
 *
 * Why: the hosted site type-checks against the PostgreSQL Prisma client, which has no desktop-only tables
 * (scripts/pg-schema.mjs DESKTOP_ONLY_MODELS). Code that passes every SQLite test can still fail the platform build
 * (the rc.10 deploy of 2026-12-04 did). This runs `npm run build` with PRISMA_CLIENT=postgresql in the upload's
 * `stage/` folder (written by deploy/antideploy/build-upload.mjs), then always restores the repository's SQLite
 * client, because the build regenerates the client inside the shared node_modules.
 *
 *   node scripts/ops/hosted-build-check.mjs <upload dir or stage dir>
 *
 * The stage borrows the repository's node_modules through a directory junction (Windows) / symlink, which is removed
 * afterwards. It is NEVER removed recursively: a recursive delete of a junction can follow it into node_modules.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const defaultRun = (cmd, args, opts) => spawnSync(cmd, args, { ...opts, shell: process.platform === "win32" && cmd === "npm", encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

/** The stage folder for an upload directory, an archive path or a stage path. */
export function stageDirOf(p) {
  const abs = path.resolve(p);
  if (path.basename(abs) === "stage") return abs;
  if (abs.endsWith(".tgz")) return path.join(path.dirname(abs), "stage");
  return path.join(abs, "stage");
}

/** Remove a link without ever following it. */
function removeLink(p) {
  try {
    fs.unlinkSync(p);
  } catch {
    fs.rmdirSync(p); // a Windows junction is removed as an empty directory entry; never { recursive: true }
  }
}

/**
 * @typedef {(cmd: string, args: string[], opts: { cwd: string, env: NodeJS.ProcessEnv }) => { status: number | null, signal?: string | null, stdout?: string, stderr?: string }} Runner
 * @param {{ stage: string, repo: string, run?: Runner, log?: (s: string) => void, siteUrl?: string }} o
 * @returns {{ ok: boolean, killed: boolean, output: string }}
 */
export function checkHostedBuild({ stage, repo, run = defaultRun, log = (s) => console.log(s), siteUrl = "https://restora-app.antideploy.app" }) {
  if (!fs.existsSync(path.join(stage, "package.json"))) throw new Error(`no upload stage at ${stage}: build it with deploy/antideploy/build-upload.mjs first`);
  const repoModules = path.join(repo, "node_modules");
  if (!fs.existsSync(repoModules)) throw new Error(`no node_modules in ${repo}`);
  const link = path.join(stage, "node_modules");
  let created = false;
  if (!fs.existsSync(link)) {
    fs.symlinkSync(repoModules, link, "junction");
    created = true;
  }
  let result;
  try {
    log("hosted-build: building the upload with the PostgreSQL client (as the platform does)...");
    const env = { ...process.env, PRISMA_CLIENT: "postgresql", NEXT_TELEMETRY_DISABLED: "1", NEXT_PUBLIC_SITE_URL: siteUrl, NODE_OPTIONS: "--max-old-space-size=3072" };
    result = run("npm", ["run", "build"], { cwd: stage, env });
  } finally {
    log("hosted-build: restoring the repository's SQLite Prisma client...");
    run(process.execPath, [path.join(repo, "node_modules", "prisma", "build", "index.js"), "generate"], { cwd: repo, env: process.env });
    run(process.execPath, [path.join(repo, "scripts", "ensure-sqlite-client.mjs")], { cwd: repo, env: process.env });
    if (created) removeLink(link);
  }
  const output = `${result?.stdout ?? ""}${result?.stderr ?? ""}`;
  const ok = result?.status === 0;
  // A build the system stopped (status null + a signal: on this laptop, usually low memory) has no type errors to show.
  const killed = !ok && (result?.status === null || result?.status === undefined || Boolean(result?.signal));
  if (killed) log(`hosted-build: the build was STOPPED${result?.signal ? ` (${result.signal})` : ""}, probably for lack of memory: close other programs and run the check again. This is not a code error.`);
  else if (!ok) {
    const errors = output.split("\n").filter((l) => /Type error|error TS|Failed to compile|Error:/.test(l)).slice(0, 12);
    log(`hosted-build: FAILED${errors.length ? `\n  ${errors.join("\n  ")}` : ""}`);
  } else log("hosted-build: the upload builds with the PostgreSQL client");
  return { ok, killed, output };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const target = process.argv[2];
  if (!target) {
    console.error("usage: node scripts/ops/hosted-build-check.mjs <upload dir | restora-upload.tgz | stage dir>");
    process.exit(2);
  }
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
  const { ok } = checkHostedBuild({ stage: stageDirOf(target), repo });
  process.exit(ok ? 0 : 1);
}
