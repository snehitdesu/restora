/**
 * Antideploy client for the production release (V6 release C-4 / Phase J). Used by .github/workflows/deploy-production.yml
 * and by an operator; every call needs the owner's approval of that deploy (the workflow's `production` environment).
 *
 *   node deploy/antideploy/deploy.mjs preflight --app <applicationId>
 *       Lists the application's variable NAMES (the API never returns values) and exits 1 if any of REQUIRED_PRODUCTION
 *       is missing. The values themselves are checked by the app's own guard in Antideploy's migration step
 *       (scripts/hosted-prisma-config.ts): a wrong value fails that step before any migration.
 *   node deploy/antideploy/deploy.mjs live --app <applicationId>
 *       Prints the id of the newest succeeded deployment: the rollback target, recorded BEFORE deploying.
 *   node deploy/antideploy/deploy.mjs deploy --app <applicationId> --archive <restora-upload.tgz> [--skip-hosted-build-check]
 *       First builds the upload with the PostgreSQL client exactly as the platform will (scripts/ops/hosted-build-check.mjs).
 *       Uploads the archive built by build-upload.mjs, then polls until `succeeded` or `failed` (exit 0 / 1). Prints the
 *       status, the failed step and the platform's error sentence; never a log body, a URL with credentials or a token.
 *       With --smoke <https base url>, a succeeded deploy is then checked from outside (deploy/railway/smoke.mjs:
 *       read-only, anonymous); a failed check exits 1 and names the rollback target recorded before the upload.
 *
 * The account token comes from ANTIDEPLOY_TOKEN only (a GitHub environment secret in CI). It is never printed.
 * API contract: GET https://antideploy.com/api/v1 (Bearer auth; account tokens pass ?applicationId=).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isAncestor } from "../../scripts/ops/check-lineage.mjs";

export const API = "https://antideploy.com/api/v1";

/**
 * Variables the RC.7 production server must have (INF-01 + the Phase C migration gate). DATABASE_URL and the platform's
 * own values are set by Antideploy itself and are not listed by name here.
 */
export const REQUIRED_PRODUCTION = [
  "AUTH_SECRET",
  "PUBLIC_BASE_URL",
  "RESTORA_DEPLOYMENT_ENVIRONMENT",
  "RESTORA_DATABASE_ENVIRONMENT",
  "PRODUCTION_DATABASE_HOST",
  "RESTORA_MIGRATION_TARGET",
  "RESTORA_PRE_MIGRATION_BACKUP",
];

export class DeployError extends Error {}

/** Variable names from a GET /secrets answer, whatever shape the list takes (strings or {key|name}). */
export function secretNames(body) {
  const lists = Array.isArray(body) ? [body] : Object.values(body ?? {}).filter(Array.isArray);
  const names = new Set();
  for (const list of lists) {
    for (const item of list) {
      if (typeof item === "string") names.add(item);
      else if (item && typeof item === "object" && typeof (item.key ?? item.name) === "string") names.add(item.key ?? item.name);
    }
  }
  return [...names].sort();
}

/** Required names that are not set. */
export const missingVariables = (names, required = REQUIRED_PRODUCTION) => required.filter((n) => !names.includes(n));

/** The deployment serving now in a GET /deployments answer (newest first): status "live" (older answers: "succeeded"), or null. */
export function liveDeploymentId(body) {
  const list = Array.isArray(body) ? body : (body?.deployments ?? body?.items ?? []);
  const ok = list.find((d) => d && d.status === "live") ?? list.find((d) => d && d.status === "succeeded");
  return ok ? String(ok.id ?? ok.deploymentId) : null;
}

/**
 * @param {{ token?: string, fetchImpl?: typeof fetch, sleep?: (ms: number) => Promise<void>, log?: (s: string) => void }} [o]
 */
export function client(o = {}) {
  const token = o.token ?? process.env.ANTIDEPLOY_TOKEN;
  if (!token) throw new DeployError("ANTIDEPLOY_TOKEN is not set");
  const f = o.fetchImpl ?? fetch;
  const sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const log = o.log ?? ((s) => console.log(s));
  const call = async (method, url, body) => {
    const res = await f(url, { method, headers: { authorization: `Bearer ${token}` }, body });
    let json = null;
    try {
      json = await res.json();
    } catch {
      json = null;
    }
    return { status: res.status, json };
  };
  const q = (app) => `applicationId=${encodeURIComponent(app)}`;

  return {
    async preflight(app) {
      const r = await call("GET", `${API}/secrets?${q(app)}`);
      if (r.status !== 200) throw new DeployError(`listing variable names failed (HTTP ${r.status})`);
      const missing = missingVariables(secretNames(r.json));
      if (missing.length) throw new DeployError(`production variables not set: ${missing.join(", ")}`);
      log(`preflight: all ${REQUIRED_PRODUCTION.length} required production variables are set (names only checked)`);
    },
    async live(app) {
      const r = await call("GET", `${API}/deployments?${q(app)}&limit=20`);
      if (r.status !== 200) throw new DeployError(`listing deployments failed (HTTP ${r.status})`);
      const id = liveDeploymentId(r.json);
      if (!id) throw new DeployError("no succeeded deployment found: no rollback target");
      return id;
    },
    async deploy(app, archive, { timeoutMs = 45 * 60_000, intervalMs = 15_000 } = {}) {
      const form = new FormData();
      form.append("archive", new Blob([fs.readFileSync(archive)]), path.basename(archive));
      const r = await call("POST", `${API}/deploy?${q(app)}`, form);
      if (r.status === 200 && r.json?.status === "unchanged") {
        log("deploy: the platform reports an identical content hash: nothing was built (already live)");
        return { status: "unchanged" };
      }
      if (r.status !== 202 || !r.json?.taskId) throw new DeployError(`upload refused (HTTP ${r.status}${r.json?.error ? `: ${r.json.error}` : ""})`);
      const taskId = String(r.json.taskId);
      log(`deploy: queued task ${taskId} (content hash ${r.json.contentHash ?? "n/a"}, ${r.json.fileCount ?? "?"} files)`);
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        await sleep(intervalMs);
        const s = await call("GET", `${API}/deployments/${encodeURIComponent(taskId)}?${q(app)}`);
        const status = s.json?.status;
        if (status === "succeeded") {
          log(`deploy: succeeded (task ${taskId})`);
          return { status, taskId };
        }
        if (status === "failed") {
          throw new DeployError(`deploy failed at step ${s.json?.failedStep ?? "unknown"}: ${s.json?.error ?? "no error sentence"}`);
        }
        if (Date.now() > deadline) throw new DeployError(`deploy still ${status ?? "unknown"} after ${Math.round(timeoutMs / 60000)} min (task ${taskId}); check it before retrying`);
        log(`deploy: ${status ?? `HTTP ${s.status}`}`);
      }
    },
  };
}

/** Check the site from outside after a deploy; exits through DeployError when any check fails. */
export async function smokeAfterDeploy(base, rollbackTo, { run } = {}) {
  const smoke = run ?? (await import("../railway/smoke.mjs")).smoke;
  const results = await smoke(base);
  for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  smoke: ${r.name}${r.detail ? `  (${r.detail})` : ""}`);
  const failed = results.filter((r) => !r.ok);
  if (failed.length) throw new DeployError(`deployed, but ${failed.length} smoke check(s) failed. Decide whether to roll back to ${rollbackTo ?? "the previous deployment"}`);
  console.log(`smoke: ${results.length}/${results.length} passed`);
  return results.length;
}

/** The commit an upload was built from (build-upload.mjs writes upload-manifest.json next to the archive), or null. */
export function uploadSourceCommit(archive) {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(path.dirname(archive), "upload-manifest.json"), "utf8"));
    return /^commit ([0-9a-f]{40})$/.exec(String(m.source ?? ""))?.[1] ?? null;
  } catch {
    return null;
  }
}

function arg(name, argv) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

export async function main(argv = process.argv.slice(2)) {
  const [cmd] = argv;
  const app = arg("--app", argv);
  if (!app) throw new DeployError("--app <applicationId> is required");
  const c = client();
  if (cmd === "preflight") await c.preflight(app);
  else if (cmd === "live") console.log(await c.live(app));
  else if (cmd === "deploy") {
    const archive = arg("--archive", argv);
    if (!archive || !fs.existsSync(archive)) throw new DeployError("--archive <restora-upload.tgz> is required and must exist");
    // Lineage: the upload must contain what is live, or the deploy would drop production changes (a real risk, 2026-11).
    const liveCommit = arg("--live-commit", argv);
    const source = uploadSourceCommit(archive);
    if (liveCommit) {
      if (!source) throw new DeployError("--live-commit given, but the archive has no upload-manifest.json with its source commit next to it");
      if (!isAncestor(liveCommit, source)) throw new DeployError(`refused: the upload (commit ${source.slice(0, 10)}) does not contain the live commit ${liveCommit}. Rebuild from a branch that has it.`);
      console.log(`lineage: the upload (${source.slice(0, 10)}) contains the live commit ${liveCommit}`);
    } else {
      console.log("lineage: not checked (pass --live-commit <sha> to refuse an upload that misses what is live)");
    }
    // Hosted-build check (roadmap G-03): the platform type-checks against the PostgreSQL client; build the upload the same
    // way here first, so a defect that only shows there is refused before anything is uploaded (rc.10, 2026-12-04).
    if (argv.includes("--skip-hosted-build-check")) console.log("hosted-build: SKIPPED (--skip-hosted-build-check)");
    else {
      const { checkHostedBuild, stageDirOf } = await import("../../scripts/ops/hosted-build-check.mjs");
      const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
      const hb = checkHostedBuild({ stage: stageDirOf(archive), repo });
      if (hb.killed) throw new DeployError("refused: the hosted-build check was stopped before it finished (see above); nothing was uploaded");
      if (!hb.ok) throw new DeployError("refused: the upload does not build with the PostgreSQL client (see the errors above); nothing was uploaded");
    }
    const smokeBase = arg("--smoke", argv);
    if (smokeBase && !/^https:\/\//.test(smokeBase)) throw new DeployError("--smoke needs the site's https address");
    const rollbackTo = smokeBase ? await c.live(app) : null;
    const r = await c.deploy(app, archive);
    if (smokeBase && r.status === "succeeded") await smokeAfterDeploy(smokeBase, rollbackTo);
  } else throw new DeployError("usage: deploy.mjs preflight|live|deploy --app <id> [--archive <file>]");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().then(
    () => process.exit(0),
    (e) => {
      console.error(`antideploy: ${e instanceof DeployError ? e.message : "unexpected error"}`);
      process.exit(1);
    },
  );
}
