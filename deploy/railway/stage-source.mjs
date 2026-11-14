/**
 * Railway image build, first stage: copy what the hosted server needs out of the Docker build context into a clean
 * directory, with the real Coders' Cafe files replaced by their synthetic stand-ins, and refuse (exit 1) when anything
 * that must not reach a hosted image is left in it.
 *
 *   node deploy/railway/stage-source.mjs <context-dir> <out-dir>
 *
 * Railway builds from the GitHub repository, so it cannot run the Antideploy upload builder (that one stages from git
 * trees). This script applies the same rules to the files Docker was given (deploy/antideploy/build-upload.mjs is the
 * source of every list and pattern used here):
 *   - only INCLUDE is copied (src, public, the SQLite and PostgreSQL Prisma sources, the hosted scripts, the build config);
 *   - CAFE_FILES (one restaurant's recipes, menu, suppliers, GSTINs) are replaced by deploy/antideploy/synthetic/, which
 *     must be marked SYNTHETIC and differ from the real file; nothing else from deploy/ is copied;
 *   - every copied file is scanned for every distinctive value of the real café files (read in memory, never printed),
 *     for environment files, databases, keys and certificates, and for secret-looking values.
 * The PostgreSQL migration history is used where it is committed (prisma/postgres/migrations); no prisma.config.ts is
 * written, because Railway runs no migration command of its own (scripts/hosted-migrate.mjs runs `migrate deploy`).
 *
 * The Dockerfile copies only <out-dir> into the image that is built and shipped; the build context (which, like the
 * GitHub repository, holds the real café files) stays in a discarded stage. Messages name files and kinds, never values.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CAFE_FILES,
  CONN_WITH_PASSWORD,
  FORBIDDEN_NAME,
  INCLUDE,
  PLACEHOLDER_PASSWORDS,
  SECRET_CONTENT,
  SYNTHETIC_DIR,
  realCafeMarkers,
} from "../antideploy/build-upload.mjs";

/** Railway's own files and the hosted migration step are needed too; the rest of INCLUDE is shared with Antideploy. */
export const RAILWAY_INCLUDE = [...INCLUDE.filter((p) => p !== "Dockerfile"), "railway.json", "deploy/railway/Dockerfile"];

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

function walk(dir, base = dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p, base) : [path.relative(base, p).split(path.sep).join("/")];
  });
}

/**
 * @param {string} context  the Docker build context (repository root)
 * @param {string} out      an empty or missing directory
 * @returns {{ problems: string[], files: number, bytes: number, digest: string, markers: number }}
 */
export function stageSource(context, out) {
  const problems = [];
  if (fs.existsSync(out) && fs.readdirSync(out).length) throw new Error("the output directory must be empty");
  fs.mkdirSync(out, { recursive: true });

  for (const rel of RAILWAY_INCLUDE) {
    const from = path.join(context, rel);
    if (!fs.existsSync(from)) {
      problems.push(`${rel}: missing from the build context`);
      continue;
    }
    fs.cpSync(from, path.join(out, rel), { recursive: true });
  }

  // The real café files, from the build context, read in memory only; their stand-ins take their place.
  const real = CAFE_FILES.map((f) => (fs.existsSync(path.join(context, f)) ? fs.readFileSync(path.join(context, f)) : null));
  for (const [i, f] of CAFE_FILES.entries()) {
    const standIn = path.join(context, SYNTHETIC_DIR, f);
    if (!fs.existsSync(standIn)) {
      problems.push(`missing stand-in ${SYNTHETIC_DIR}/${f}`);
      continue;
    }
    const buf = fs.readFileSync(standIn);
    if (!/SYNTHETIC/.test(buf.toString("utf8"))) problems.push(`${f}: stand-in is not marked SYNTHETIC`);
    if (real[i] && sha256(buf) === sha256(real[i])) problems.push(`${f}: stand-in is identical to the real café file`);
    fs.mkdirSync(path.dirname(path.join(out, f)), { recursive: true });
    fs.writeFileSync(path.join(out, f), buf);
  }
  if (real.some((b) => !b)) problems.push("the real café files are missing from the build context: the image cannot be checked against them");

  const files = walk(out).sort();
  const cafe = files.filter((f) => f.startsWith("prisma/coders-cafe/"));
  if (JSON.stringify(cafe) !== JSON.stringify([...CAFE_FILES].sort())) problems.push(`prisma/coders-cafe/ must hold exactly the ${CAFE_FILES.length} stand-ins`);
  if (files.some((f) => f.startsWith("deploy/") && f !== "deploy/railway/Dockerfile")) problems.push("nothing from deploy/ other than deploy/railway/Dockerfile may be staged");

  const markers = real.every(Boolean) ? realCafeMarkers({ menuTs: real[0].toString("utf8"), reviewTs: real[1].toString("utf8"), recipesJson: real[2].toString("utf8") }) : new Map();
  const hits = new Set();
  const digest = createHash("sha256");
  let bytes = 0;
  for (const f of files) {
    const buf = fs.readFileSync(path.join(out, f));
    bytes += buf.length;
    digest.update(`${f}\0${sha256(buf)}\n`);
    for (const [re, kind] of FORBIDDEN_NAME) if (re.test(f)) problems.push(`${f}: ${kind} must not be in the image`);
    const text = buf.toString("latin1");
    for (const [re, kind] of SECRET_CONTENT) if (re.test(text)) problems.push(`${f}: contains a ${kind}`);
    for (const m of text.matchAll(CONN_WITH_PASSWORD)) if (!PLACEHOLDER_PASSWORDS.test(m[1])) problems.push(`${f}: contains a connection string with a password`);
    const utf8 = buf.toString("utf8");
    for (const [value, kind] of markers) if (utf8.includes(value)) hits.add(`${f}: real café data (${kind})`);
  }
  problems.push(...hits);
  return { problems, files: files.length, bytes, digest: digest.digest("hex"), markers: markers.size };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [context, out] = process.argv.slice(2);
  if (!context || !out) {
    console.error("usage: node deploy/railway/stage-source.mjs <context-dir> <out-dir>");
    process.exit(2);
  }
  try {
    const r = stageSource(path.resolve(context), path.resolve(out));
    if (r.problems.length) {
      console.error(`stage-source: refused (${r.problems.length} problem(s)); nothing may be built from this context:`);
      for (const p of r.problems) console.error(`  - ${p}`);
      process.exit(1);
    }
    console.log(`stage-source: ${r.files} files, ${r.bytes} bytes, ${r.markers} café markers checked, staged-tree sha256 ${r.digest}`);
  } catch (e) {
    console.error(`stage-source: ${e.message}`);
    process.exit(1);
  }
}
