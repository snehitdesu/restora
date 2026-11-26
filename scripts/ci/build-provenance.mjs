/**
 * Build provenance for a desktop release (V6 release C-7): what was built, from what, by which run, with which tools.
 *
 *   node scripts/ci/build-provenance.mjs <dir>/SHA256SUMS.txt > <dir>/build-provenance.json
 *
 * - Re-hashes every file listed in SHA256SUMS.txt (paths relative to that file) and exits 1 on any mismatch or
 *   missing file, so the record can never describe bytes that are not there.
 * - Records the source commit (GITHUB_SHA, else `git rev-parse HEAD`) and whether the checkout was clean, the
 *   GitHub run, the runner image, Node / npm, the package-lock.json SHA-256 and the electron / electron-builder
 *   versions resolved in the lockfile.
 * Reads no secret: only GITHUB_* / RUNNER_* / ImageOS / ImageVersion variables are recorded, and only by name.
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const sha256File = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");

/** "hash  name" / "hash *name" lines of a sha256sum file. */
export function parseSums(text) {
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const m = /^([0-9a-f]{64}) [ *](.+)$/i.exec(line.trim());
    if (!m) throw new Error(`unreadable line in SHA256SUMS: ${JSON.stringify(line.slice(0, 80))}`);
    out.push({ file: m[2], sha256: m[1].toLowerCase() });
  }
  if (out.length === 0) throw new Error("SHA256SUMS lists no file");
  return out;
}

/** Version of a package as resolved in package-lock.json (lockfile v2/v3). */
export function lockedVersion(lock, name) {
  return lock.packages?.[`node_modules/${name}`]?.version ?? null;
}

function git(args, cwd) {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

/**
 * @param {string} sumsPath
 * @param {{ env?: Record<string, string | undefined>, root?: string, now?: Date, npmVersion?: string | null }} [o]
 */
export function buildProvenance(sumsPath, o = {}) {
  const env = o.env ?? process.env;
  const root = o.root ?? process.cwd();
  const dir = path.dirname(sumsPath);
  const listed = parseSums(fs.readFileSync(sumsPath, "utf8"));
  const artifacts = listed.map(({ file, sha256 }) => {
    const p = path.join(dir, file);
    if (!fs.existsSync(p)) throw new Error(`${file} is listed in SHA256SUMS but missing`);
    const actual = sha256File(p);
    if (actual !== sha256) throw new Error(`${file}: SHA-256 does not match SHA256SUMS`);
    return { file, sha256, bytes: fs.statSync(p).size };
  });
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  const lockPath = path.join(root, "package-lock.json");
  const lock = JSON.parse(fs.readFileSync(lockPath, "utf8"));
  const commit = env.GITHUB_SHA || git(["rev-parse", "HEAD"], root);
  const status = git(["status", "--porcelain", "--untracked-files=no"], root);
  const server = env.GITHUB_SERVER_URL || "https://github.com";
  return {
    schema: "restora.build-provenance/1",
    product: pkg.productName ?? "RESTORA",
    version: pkg.version,
    source: {
      repository: env.GITHUB_REPOSITORY ?? null,
      commit,
      ref: env.GITHUB_REF ?? null,
      trackedFilesClean: status === null ? null : status === "",
    },
    run: env.GITHUB_RUN_ID
      ? {
          id: env.GITHUB_RUN_ID,
          attempt: env.GITHUB_RUN_ATTEMPT ?? null,
          workflow: env.GITHUB_WORKFLOW_REF ?? env.GITHUB_WORKFLOW ?? null,
          url: env.GITHUB_REPOSITORY ? `${server}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}` : null,
          event: env.GITHUB_EVENT_NAME ?? null,
        }
      : null,
    environment: {
      runnerOs: env.RUNNER_OS ?? process.platform,
      runnerArch: env.RUNNER_ARCH ?? process.arch,
      image: env.ImageOS ? `${env.ImageOS} ${env.ImageVersion ?? ""}`.trim() : null,
      node: process.version,
      npm: o.npmVersion === undefined ? npmVersion() : o.npmVersion,
    },
    lockfile: { file: "package-lock.json", sha256: sha256File(lockPath) },
    toolchain: {
      electron: lockedVersion(lock, "electron"),
      electronBuilder: lockedVersion(lock, "electron-builder"),
      appBuilderLib: lockedVersion(lock, "app-builder-lib"),
      next: lockedVersion(lock, "next"),
      prisma: lockedVersion(lock, "prisma"),
    },
    artifacts,
    signed: Boolean(env.CSC_LINK),
    builtAt: (o.now ?? new Date()).toISOString(),
  };
}

function npmVersion() {
  try {
    return execFileSync(process.platform === "win32" ? "npm.cmd" : "npm", ["-v"], { encoding: "utf8", shell: process.platform === "win32" }).trim();
  } catch {
    return null;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const sums = process.argv[2];
  if (!sums) {
    console.error("usage: node scripts/ci/build-provenance.mjs <dir>/SHA256SUMS.txt");
    process.exit(2);
  }
  try {
    process.stdout.write(`${JSON.stringify(buildProvenance(sums), null, 2)}\n`);
  } catch (e) {
    console.error(`build-provenance: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
}
