/**
 * Builds the Antideploy upload for the combined RESTORA website + restaurant app (one Next.js server on PostgreSQL).
 *
 *   node deploy/antideploy/build-upload.mjs --out <dir> [--ref <commit-ish> | --worktree]
 *
 * Source: a committed ref (default HEAD) or, with --worktree, the working tree as it stands (tracked plus untracked
 * files that are not ignored), snapshotted into a git tree through a TEMPORARY index: the real index, the stash and
 * the working tree are never touched. The tree id is recorded so the upload can be matched to a commit later
 * (`git rev-parse <commit>^{tree}`). Text files are taken as committed (LF), whatever core.autocrlf says.
 *
 * The real Coders' Cafe files (prisma/coders-cafe/: one restaurant's recipes, menu, suppliers, GSTINs, opening stock)
 * are never staged. Their place is taken by the invented stand-ins in deploy/antideploy/synthetic/ from the same tree;
 * the hosted edition never reads them (the import endpoints are desktop-only), they only let the server type-check.
 *
 * Prisma layout (stage only; README "Prisma migrations on Antideploy"). Antideploy runs `npx prisma migrate deploy`
 * before a release when the upload has a prisma/migrations folder, and `npx prisma db push` when it has none. The
 * repository's prisma/migrations is the SQLite (desktop) history and is never staged; instead the stage gets:
 *   - prisma/migrations: exact copies of the committed prisma/postgres/migrations, each checked by SHA-256 against its
 *     git blob (prisma/postgres/migrations itself is not shipped: one history in the image);
 *   - prisma/postgres/schema.prisma: scripts/pg-schema.mjs of the staged tree (the image build writes the same bytes);
 *   - prisma.config.ts: HOSTED_PRISMA_CONFIG, whose policy is scripts/hosted-prisma-config.ts (that schema and that
 *     history, migrations on the direct endpoint, `db push` and every other writing command refused before Prisma
 *     reads a schema or connects).
 * prisma/schema.prisma stays the committed SQLite schema, byte for byte.
 *
 * Fails closed (exit 1, no archive written) when the staged upload has:
 *   - a value from the real café files: every GSTIN, phone number, e-mail address, supplier name and long text
 *     (recipe methods, notes) found in them, read in memory and never printed, must be absent from every staged file;
 *   - an environment file, a database, a dump, a key, a certificate or a credentials file;
 *   - a secret-looking value (private key, cloud or platform token, a connection string with a password);
 *   - more files or bytes than Antideploy accepts (4,000 files, 28 MiB).
 * Messages name the file and the kind of finding, never the value.
 *
 * Output: <out>/restora-upload.tgz, <out>/upload-manifest.json (every file with its size and SHA-256) and <out>/stage/.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Windows' own bsdtar: Git's GNU tar reads "C:\..." as a remote host. */
const WIN_TAR = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");
const TAR = process.platform === "win32" && fs.existsSync(WIN_TAR) ? WIN_TAR : "tar";
const MAX_FILES = 4000;
const MAX_BYTES = 29_360_128; // Antideploy maxFileBytes / maxTotalBytes (28 MiB)

/** What the image needs to build and run (Dockerfile, scripts/hosted-migrate.mjs). Everything else stays out. */
export const INCLUDE = [
  "src",
  "public",
  "prisma/schema.prisma",
  "prisma/demo-cafe", // the invented sample café + the public demo (src/server/services/demo.ts imports its seed)
  "prisma/postgres/migrations",
  "scripts/prisma-generate-for-target.mjs",
  "scripts/pg-schema.mjs",
  "scripts/hosted-migrate.mjs",
  "scripts/hosted-prisma-config.ts",
  "package.json",
  "package-lock.json",
  "next.config.mjs",
  "tsconfig.json",
  "postcss.config.mjs",
  "tailwind.config.ts",
  ".eslintrc.json",
  "Dockerfile",
  ".dockerignore",
];
export const SYNTHETIC_DIR = "deploy/antideploy/synthetic";
/** The real café files that src/ imports, each replaced by its stand-in. */
export const CAFE_FILES = ["prisma/coders-cafe/menu.ts", "prisma/coders-cafe/source/review.ts", "prisma/coders-cafe/source/coders_cafe_recipes.json"];

/** The committed PostgreSQL history, the conventional folder Antideploy looks for, and the generated PostgreSQL schema. */
export const PG_HISTORY = "prisma/postgres/migrations";
export const HOSTED_HISTORY = "prisma/migrations";
export const HOSTED_PG_SCHEMA = "prisma/postgres/schema.prisma";
/** The upload's prisma.config.ts. Never committed at the repository root (it would switch local Prisma to PostgreSQL). */
export const HOSTED_PRISMA_CONFIG = `// HOSTED ONLY: written into the Antideploy upload by deploy/antideploy/build-upload.mjs. The repository root has no
// Prisma config on purpose (development, tests and the desktop app keep the SQLite schema and its migrations).
// Schema prisma/postgres/schema.prisma, history prisma/migrations, refused commands: scripts/hosted-prisma-config.ts.
import { hostedPrismaConfig } from "./scripts/hosted-prisma-config";

export default hostedPrismaConfig();
`;

export const FORBIDDEN_NAME = [
  [/(^|\/)\.env($|\.)/i, "environment file"],
  [/\.(db|db-journal|db-wal|db-shm|sqlite|sqlite3)$/i, "database file"],
  [/\.(dump|bak|backup)(\.|$)/i, "database dump or backup"],
  [/\.(pem|key|p12|pfx|crt|cer|jks|keystore)$/i, "key or certificate"],
  [/(^|\/)id_(rsa|ed25519|ecdsa)/i, "SSH key"],
  [/(^|\/)(\.npmrc|\.netrc|\.pgpass)$/i, "credentials file"],
  [/(secrets?|credentials?)[^/]*\.json$/i, "credentials file"],
  [/(^|\/)\.antideploy(\.json|\/)/i, "Antideploy config"],
];
export const SECRET_CONTENT = [
  // A key body must follow (a form placeholder "-----BEGIN PRIVATE KEY-----..." is not a key); \n may be escaped (JSON).
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----(?:\s|\\[rn])*[A-Za-z0-9+/=]{40,}/, "private key"],
  [/\bAKIA[0-9A-Z]{16}\b/, "AWS access key id"],
  [/\b(?:nak|nsk)_(?:live|test)_[A-Za-z0-9]{8,}/, "storage access key"],
  [/\badu_[A-Za-z0-9_-]{16,}/, "Antideploy account token"],
  [/\bnpg_[A-Za-z0-9]{8,}/, "Neon database password"],
  [/\brzp_live_[A-Za-z0-9]{6,}/, "Razorpay live key"],
  [/\b(?:sk|rk)_live_[A-Za-z0-9]{8,}/, "live API secret"],
  [/\bgh[pousr]_[A-Za-z0-9]{30,}|\bgithub_pat_[A-Za-z0-9_]{20,}/, "GitHub token"],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/, "Slack token"],
  [/\bre_[A-Za-z0-9]{8,}_[A-Za-z0-9]{8,}/, "Resend API key"],
  [/\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/, "JSON web token"],
];
/** postgres://user:password@host with a real-looking password (documentation placeholders are allowed). */
export const CONN_WITH_PASSWORD = /\bpostgres(?:ql)?:\/\/[^\s:/@"'`]+:([^\s@"'`]+)@/gi;
export const PLACEHOLDER_PASSWORDS = /^(?:password|pass|pw|secret|postgres|changeme|change-me|example|test|p|x+|\*+|<[^>]*>|\$\{[^}]*\}|\$[A-Z_]+|%[A-Z_]+%|\.\.\.)$/i;

function git(args, opts = {}) {
  return execFileSync("git", args, { encoding: opts.encoding ?? "utf8", maxBuffer: 1 << 28, ...opts });
}

function parseArgs(argv) {
  const a = { out: null, ref: null, worktree: false, explain: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--out") a.out = argv[++i];
    else if (argv[i] === "--ref") a.ref = argv[++i];
    else if (argv[i] === "--worktree") a.worktree = true;
    else if (argv[i] === "--explain") a.explain = true;
    else throw new Error(`unknown argument ${argv[i]}`);
  }
  if (!a.out) throw new Error("--out <dir> is required");
  if (a.worktree && a.ref) throw new Error("use --ref or --worktree, not both");
  return a;
}

/** A tree id for the working tree (tracked + untracked, not ignored), made with a throw-away index. */
function worktreeTree(root) {
  const index = path.join(os.tmpdir(), `restora-upload-index-${process.pid}-${Date.now()}`);
  const env = { ...process.env, GIT_INDEX_FILE: index };
  try {
    git(["read-tree", "HEAD"], { cwd: root, env });
    git(["-c", "core.autocrlf=input", "-c", "core.safecrlf=false", "add", "-A", "--", "."], { cwd: root, env });
    return git(["write-tree"], { cwd: root, env }).trim();
  } finally {
    fs.rmSync(index, { force: true });
  }
}

function walk(dir, base = dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p, base) : [path.relative(base, p).split(path.sep).join("/")];
  });
}

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

/**
 * Distinctive values from the real café files, in memory only: GSTINs, phone numbers and e-mail addresses anywhere in
 * them; the supplier records (names, legal names, addresses, contacts); the owner's review notes and open questions;
 * recipe method and plating text; the source checksum. Dish and ingredient names are not markers: they are generic
 * words that appear in any restaurant software.
 */
export function realCafeMarkers({ menuTs, reviewTs, recipesJson }) {
  const markers = new Map(); // value -> kind
  const add = (v, kind, min = 6) => {
    const s = String(v ?? "").trim();
    if (s.length >= min) markers.set(s, kind);
  };
  for (const t of [menuTs, reviewTs, recipesJson]) {
    for (const m of t.matchAll(/\b\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/g)) add(m[0], "GSTIN");
    for (const m of t.matchAll(/(?<![\dA-Za-z])(?:\+?91[\s-]?)?[6-9]\d{9}(?![\dA-Za-z])/g)) add(m[0].replace(/[\s+-]/g, "").slice(-10), "phone number");
    for (const m of t.matchAll(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g)) add(m[0], "e-mail address");
  }
  const suppliers = /export const SUPPLIERS\b[\s\S]*?\]\s*as const;/.exec(reviewTs)?.[0] ?? "";
  for (const m of suppliers.matchAll(/\b(name|companyName|legalName|address|contact|phone|email|gstin)\s*:\s*"([^"]+)"/g)) add(m[2], "supplier record");
  for (const m of reviewTs.matchAll(/\b(note|question)\s*:\s*"([^"]+)"/g)) add(m[2], "owner's review note", 30);
  for (const m of reviewTs.matchAll(/\bSOURCE_SHA256\s*=\s*"([0-9a-f]{64})"/g)) add(m[1], "source checksum");
  let recipes = {};
  try {
    recipes = JSON.parse(recipesJson);
  } catch {
    markers.set("\u0000unparseable", "unparseable recipe file");
  }
  const prose = (v) => (Array.isArray(v) ? v.forEach(prose) : typeof v === "string" ? add(v, "recipe text", 30) : undefined);
  for (const r of [...(recipes.preps ?? []), ...(recipes.menu ?? [])]) {
    prose(r?.method);
    prose(r?.plating);
    prose(r?.storage);
  }
  return markers;
}

/**
 * Builds the hosted Prisma layout in the stage (see the header): prisma/migrations from the committed PostgreSQL history
 * (every file checked by SHA-256 against its git blob), prisma/postgres/schema.prisma, prisma.config.ts. Problems are
 * pushed to `problems`; returns what was staged, for the manifest.
 */
function stageHostedPrisma(stage, root, tree, problems) {
  const at = (p) => path.join(stage, ...p.split("/"));
  const blob = (p) => git(["show", `${tree}:${p}`], { cwd: root, encoding: "buffer" });
  if (fs.existsSync(at(HOSTED_HISTORY))) problems.push(`${HOSTED_HISTORY} came from the tree: the SQLite history must never be staged`);

  // The committed PostgreSQL history: relative path -> SHA-256 of its git blob.
  const committed = new Map();
  for (const entry of git(["ls-tree", "-r", "-z", "--full-tree", tree, "--", PG_HISTORY], { cwd: root }).split("\0").filter(Boolean)) {
    const [meta, file] = entry.split("\t");
    const [, type, id] = meta.split(" ");
    if (type === "blob") committed.set(file.slice(PG_HISTORY.length + 1), sha256(git(["cat-file", "blob", id], { cwd: root, encoding: "buffer" })));
  }
  const migrations = [...new Set([...committed.keys()].filter((f) => f.includes("/")).map((f) => f.split("/")[0]))].sort();
  if (migrations.length === 0) problems.push(`${PG_HISTORY} has no committed migration`);
  for (const m of migrations) if (!committed.has(`${m}/migration.sql`)) problems.push(`${PG_HISTORY}/${m} has no migration.sql`);
  if (!committed.has("migration_lock.toml")) problems.push(`${PG_HISTORY}/migration_lock.toml is missing`);

  const stagedHistory = fs.existsSync(at(PG_HISTORY)) ? walk(at(PG_HISTORY)).sort() : [];
  if (JSON.stringify(stagedHistory) !== JSON.stringify([...committed.keys()].sort())) problems.push(`${PG_HISTORY}: the staged files are not exactly the committed ones`);
  let verified = 0;
  for (const [rel, expected] of committed) {
    const from = path.join(at(PG_HISTORY), ...rel.split("/"));
    const to = path.join(at(HOSTED_HISTORY), ...rel.split("/"));
    if (!fs.existsSync(from)) continue;
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
    if (sha256(fs.readFileSync(to)) === expected) verified++;
    else problems.push(`${HOSTED_HISTORY}/${rel}: SHA-256 differs from the committed ${PG_HISTORY}/${rel}`);
  }
  if (verified !== committed.size) problems.push(`${HOSTED_HISTORY}: ${verified} of ${committed.size} files verified`);
  fs.rmSync(at(PG_HISTORY), { recursive: true, force: true });
  const lock = fs.existsSync(at(`${HOSTED_HISTORY}/migration_lock.toml`)) ? fs.readFileSync(at(`${HOSTED_HISTORY}/migration_lock.toml`), "utf8") : "";
  if (!/^\s*provider\s*=\s*"postgresql"\s*$/m.test(lock)) problems.push(`${HOSTED_HISTORY}/migration_lock.toml does not say provider = "postgresql"`);

  // prisma/schema.prisma ships unchanged (SQLite); the PostgreSQL schema is generated from it by the staged pg-schema.mjs.
  const sqlite = fs.existsSync(at("prisma/schema.prisma")) ? fs.readFileSync(at("prisma/schema.prisma")) : Buffer.alloc(0);
  if (sha256(sqlite) !== sha256(blob("prisma/schema.prisma"))) problems.push("prisma/schema.prisma differs from the committed SQLite schema");
  if (!/provider\s*=\s*"sqlite"/.test(sqlite.toString("utf8"))) problems.push("prisma/schema.prisma is not the SQLite schema");
  try {
    execFileSync(process.execPath, ["scripts/pg-schema.mjs"], { cwd: stage, stdio: "pipe" });
  } catch (e) {
    problems.push(`scripts/pg-schema.mjs failed: ${String(e.stderr ?? e.message).trim().split("\n").at(-1)}`);
  }
  const pg = fs.existsSync(at(HOSTED_PG_SCHEMA)) ? fs.readFileSync(at(HOSTED_PG_SCHEMA), "utf8") : "";
  if (!pg.startsWith("// GENERATED by scripts/pg-schema.mjs") || !/provider\s*=\s*"postgresql"/.test(pg)) problems.push(`${HOSTED_PG_SCHEMA} was not generated`);

  fs.writeFileSync(at("prisma.config.ts"), HOSTED_PRISMA_CONFIG);
  if (!fs.existsSync(at("scripts/hosted-prisma-config.ts"))) problems.push("scripts/hosted-prisma-config.ts is missing (prisma.config.ts imports it)");

  return {
    config: "prisma.config.ts",
    schema: HOSTED_PG_SCHEMA,
    migrations: HOSTED_HISTORY,
    migrationCount: migrations.length,
    newestMigration: migrations.at(-1) ?? null,
    filesVerifiedBySha256: verified,
    sqliteSchemaSha256: sha256(sqlite),
    postgresSchemaSha256: sha256(Buffer.from(pg, "utf8")),
  };
}

/** A value's fingerprint for --explain: its kind, length and hash prefix, never the value. */
const fingerprint = (value) => `len ${value.length}, sha256 ${sha256(value).slice(0, 12)}`;

/** --out is emptied first, so it must be a dedicated directory: outside the repository, and new, empty or an earlier upload. */
function assertSafeOut(out, root) {
  // a is b or lies under b (path.relative gives "" or a path without ".."; across Windows drives it is absolute).
  const within = (a, b) => {
    const rel = path.relative(b, a);
    return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
  };
  if (within(out, root) || within(root, out)) throw new Error("--out must be a directory outside the repository (not the repository, inside it or one of its parents)");
  if (path.parse(out).root === out || out === os.homedir()) throw new Error("--out must be a dedicated directory, not a drive root or the home folder");
  if (fs.existsSync(out) && fs.readdirSync(out).length > 0 && !fs.existsSync(path.join(out, "upload-manifest.json")) && !fs.existsSync(path.join(out, "stage"))) {
    throw new Error("--out exists and is not an earlier upload directory: choose a new or empty directory");
  }
}

export function build(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  const root = git(["rev-parse", "--show-toplevel"]).trim();
  const out = path.resolve(args.out);
  assertSafeOut(out, root);
  const stage = path.join(out, "stage");
  const commit = args.worktree ? null : git(["rev-parse", "--verify", `${args.ref ?? "HEAD"}^{commit}`], { cwd: root }).trim();
  const tree = args.worktree ? worktreeTree(root) : git(["rev-parse", `${commit}^{tree}`], { cwd: root }).trim();
  const problems = [];

  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(stage, { recursive: true });
  const tarFile = path.join(out, "source.tar");
  git(["-c", "core.autocrlf=false", "archive", "--format=tar", "-o", tarFile, tree, ...INCLUDE, SYNTHETIC_DIR], { cwd: root });
  execFileSync(TAR, ["-xf", tarFile, "-C", stage]);
  fs.rmSync(tarFile, { force: true });

  // Stand-ins take the café files' place; nothing else from deploy/ ships.
  for (const f of CAFE_FILES) {
    const from = path.join(stage, SYNTHETIC_DIR, f);
    if (!fs.existsSync(from)) problems.push(`missing stand-in ${SYNTHETIC_DIR}/${f}`);
    else {
      fs.mkdirSync(path.dirname(path.join(stage, f)), { recursive: true });
      fs.renameSync(from, path.join(stage, f));
    }
  }
  fs.rmSync(path.join(stage, "deploy"), { recursive: true, force: true });
  const hostedPrisma = stageHostedPrisma(stage, root, tree, problems);

  const files = walk(stage).sort();
  const cafeStaged = files.filter((f) => f.startsWith("prisma/coders-cafe/"));
  if (JSON.stringify(cafeStaged) !== JSON.stringify([...CAFE_FILES].sort())) problems.push(`prisma/coders-cafe/ must hold exactly the ${CAFE_FILES.length} stand-ins`);

  // The real café files, from the same tree, read in memory only.
  const real = CAFE_FILES.map((f) => git(["show", `${tree}:${f}`], { cwd: root, encoding: "buffer" }));
  CAFE_FILES.forEach((f, i) => {
    const staged = fs.existsSync(path.join(stage, f)) ? fs.readFileSync(path.join(stage, f)) : null;
    if (!staged || !/SYNTHETIC/.test(staged.toString("utf8"))) problems.push(`${f}: stand-in is not marked SYNTHETIC`);
    if (staged && sha256(staged) === sha256(real[i])) problems.push(`${f}: identical to the real café file`);
  });
  const [menuTs, reviewTs, recipesJson] = real.map((b) => b.toString("utf8"));
  const markers = realCafeMarkers({ menuTs, reviewTs, recipesJson });
  if (fs.existsSync(path.join(stage, "Dockerfile")) && fs.readFileSync(path.join(stage, "Dockerfile")).includes(0x0d)) problems.push("Dockerfile has CR line endings (sh -c would break)");

  let total = 0;
  const manifest = [];
  const hits = new Map();
  for (const f of files) {
    const buf = fs.readFileSync(path.join(stage, f));
    total += buf.length;
    manifest.push({ path: f, bytes: buf.length, sha256: sha256(buf) });
    if (buf.length > MAX_BYTES) problems.push(`${f}: larger than ${MAX_BYTES} bytes`);
    for (const [re, kind] of FORBIDDEN_NAME) if (re.test(f)) problems.push(`${f}: ${kind} must not be uploaded`);
    const text = buf.toString("latin1");
    for (const [re, kind] of SECRET_CONTENT) if (re.test(text)) problems.push(`${f}: contains a ${kind}`);
    for (const m of text.matchAll(CONN_WITH_PASSWORD)) if (!PLACEHOLDER_PASSWORDS.test(m[1])) problems.push(`${f}: contains a connection string with a password`);
    const utf8 = buf.toString("utf8");
    for (const [value, kind] of markers) if (utf8.includes(value)) hits.set(`${f}: real café data (${kind}${args.explain ? `; ${fingerprint(value)}` : ""})`, true);
  }
  for (const h of hits.keys()) problems.push(h);
  if (files.length > MAX_FILES) problems.push(`${files.length} files, more than ${MAX_FILES}`);
  if (total > MAX_BYTES) problems.push(`${total} bytes, more than ${MAX_BYTES}`);

  const summary = {
    createdAt: new Date().toISOString(),
    source: args.worktree ? "working tree (temporary index)" : `commit ${commit}`,
    tree,
    files: files.length,
    bytes: total,
    topLevel: [...new Set(files.map((f) => f.split("/")[0]))].sort(),
    synthetic: CAFE_FILES.map((f) => ({ path: f, sha256: manifest.find((m) => m.path === f)?.sha256 ?? null })),
    hostedPrisma,
    checks: { realCafeMarkers: markers.size, forbiddenNamePatterns: FORBIDDEN_NAME.length, secretPatterns: SECRET_CONTENT.length + 1, problems: problems.length },
  };
  if (problems.length) {
    fs.rmSync(out, { recursive: true, force: true });
    console.error(`REFUSED: ${problems.length} problem(s); nothing was written.\n- ${problems.join("\n- ")}`);
    return 1;
  }
  const tgz = path.join(out, "restora-upload.tgz");
  execFileSync(TAR, ["-czf", tgz, "-C", stage, "."]);
  summary.archive = { file: "restora-upload.tgz", bytes: fs.statSync(tgz).size, sha256: sha256(fs.readFileSync(tgz)) };
  if (summary.archive.bytes > MAX_BYTES) {
    fs.rmSync(out, { recursive: true, force: true });
    console.error(`REFUSED: the archive is ${summary.archive.bytes} bytes, more than ${MAX_BYTES}`);
    return 1;
  }
  fs.writeFileSync(path.join(out, "upload-manifest.json"), JSON.stringify({ ...summary, manifest }, null, 1));
  console.log(JSON.stringify(summary, null, 1));
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exit(build());
  } catch (e) {
    console.error(`build-upload: ${e.message}`);
    process.exit(1);
  }
}
