/**
 * V6 release Phase D (C-1..C-8): release and deployment policy of the GitHub workflows, checked on the files
 * themselves (GitHub cannot be run here), plus the provenance recorder and the Antideploy client.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { buildProvenance, lockedVersion, parseSums } from "../../scripts/ci/build-provenance.mjs";
import { client, DeployError, liveDeploymentId, missingVariables, REQUIRED_PRODUCTION, secretNames, smokeAfterDeploy, uploadSourceCommit } from "../../deploy/antideploy/deploy.mjs";

const root = process.cwd();
const wfDir = path.join(root, ".github", "workflows");
const read = (f: string) => fs.readFileSync(path.join(wfDir, f), "utf8").replace(/\r\n/g, "\n");
const workflows = fs.readdirSync(wfDir).filter((f) => /\.ya?ml$/.test(f));

/** The text of the top-level `on:` block. */
const onBlock = (y: string) => /^on:\n((?:[ \t]+.*\n|\n)*)/m.exec(y)?.[1] ?? "";
/** The text of one job (from `  <name>:` to the next 2-space key). */
const job = (y: string, name: string) => new RegExp(`^  ${name}:\\n((?:    .*\\n|\\n)*)`, "m").exec(y)?.[1] ?? "";

describe("workflows: supply chain (C-6)", () => {
  it("has the expected workflows", () => {
    expect(workflows.sort()).toEqual(["ci.yml", "deploy-production.yml", "deploy-staging.yml", "release.yml"]);
  });

  it("every third-party action is pinned to a full commit SHA", () => {
    for (const f of workflows) {
      for (const m of read(f).matchAll(/^\s*(?:-\s*)?uses:\s*(\S+)/gm)) {
        const ref = m[1];
        if (ref.startsWith("./")) continue;
        expect(ref, `${f}: ${ref}`).toMatch(/^[\w.-]+\/[\w.-]+(\/[\w./-]+)?@[0-9a-f]{40}$/);
      }
    }
  });

  it("every workflow defaults to read-only contents", () => {
    for (const f of workflows) expect(read(f), f).toMatch(/^permissions:\n  contents: read\n/m);
  });

  it("Dependabot watches the pinned actions", () => {
    expect(fs.readFileSync(path.join(root, ".github", "dependabot.yml"), "utf8")).toMatch(/package-ecosystem: github-actions/);
  });
});

describe("workflows: CI triggers, signing and the DEF-01 guard (C-1, C-5, C-8)", () => {
  const ci = read("ci.yml");

  it("CI runs on main, release/** branches, pull requests, and when release.yml calls it", () => {
    const on = onBlock(ci);
    expect(on).toMatch(/push:\n\s+branches: \[main, "release\/\*\*"\]/);
    expect(on).toMatch(/^\s+pull_request:/m);
    expect(on).toMatch(/^\s+workflow_call:/m);
  });

  it("CI never deploys and holds no deployment credential", () => {
    for (const f of ["ci.yml", "release.yml", "deploy-staging.yml"]) {
      expect(read(f), f).not.toMatch(/ANTIDEPLOY_TOKEN|RAILWAY_TOKEN|antideploy\.com\/api|deploy\.mjs (deploy|preflight)/);
    }
  });

  it("the Windows job signs only on a v* tag run", () => {
    const desktop = job(ci, "desktop");
    const signing = /- name: "Signing:[^\n]*\n((?:\s{8}.*\n)*)/.exec(desktop)?.[0] ?? "";
    expect(signing).toMatch(/if: startsWith\(github\.ref, 'refs\/tags\/v'\)/);
    expect(signing).toMatch(/secrets\.WIN_CSC_LINK/);
  });

  it("macOS jobs are outside the Windows-only release gate: manual scope=full runs only", () => {
    expect(job(ci, "desktop-macos")).toMatch(/if: github\.event_name == 'workflow_dispatch' && inputs\.scope == 'full'/);
    expect(ci).toMatch(/options: \[qualification, full\]\n\s+default: qualification/);
  });

  it("the DEF-01 guard runs before anything is packaged, and the sums and provenance are uploaded", () => {
    const desktop = job(ci, "desktop");
    const guard = desktop.indexOf("tests/desktop/portable-unpack.test.ts");
    expect(guard).toBeGreaterThan(0);
    expect(guard).toBeLessThan(desktop.indexOf("electron-builder --dir"));
    expect(desktop.indexOf("scripts/ci/build-provenance.mjs")).toBeGreaterThan(desktop.indexOf("SHA256SUMS.txt"));
    expect(desktop).toMatch(/dist-desktop\/build-provenance\.json/);
  });
});

describe("workflows: release (C-2, C-7)", () => {
  const rel = read("release.yml");

  it("runs only for v* tags and only after the full CI passed", () => {
    expect(onBlock(rel).trim()).toBe('push:\n    tags: ["v*"]');
    expect(job(rel, "ci")).toMatch(/uses: \.\/\.github\/workflows\/ci\.yml/);
    expect(job(rel, "ci")).toMatch(/needs: preflight/);
    expect(job(rel, "draft-release")).toMatch(/needs: ci/);
  });

  it("checks the tag against package.json and a release branch before building", () => {
    const pre = job(rel, "preflight");
    expect(pre).toMatch(/GITHUB_REF_NAME.*v\$\{version\}/);
    expect(pre).toMatch(/origin\/\(main\|release\/\.\+\)/);
  });

  it("creates a DRAFT release from verified bytes; contents: write only in that job", () => {
    const draft = job(rel, "draft-release");
    expect(draft).toMatch(/sha256sum -c SHA256SUMS\.txt/);
    expect(draft).toMatch(/provenance commit differs from the tag commit/);
    expect(draft).toMatch(/gh release create "\$\{GITHUB_REF_NAME\}" --draft --verify-tag/);
    expect(draft).toMatch(/permissions:\n\s+contents: write/);
    expect(rel.match(/contents: write/g)?.length).toBe(1);
  });
});

describe("workflows: deployment protection (C-3, C-4)", () => {
  const prod = read("deploy-production.yml");
  const stg = read("deploy-staging.yml");

  it("production deploys ONLY by manual dispatch: never on push, tag, schedule, pull request or another workflow", () => {
    const on = onBlock(prod);
    expect(on).toMatch(/^  workflow_dispatch:/m);
    expect(on).not.toMatch(/^  (push|pull_request|pull_request_target|schedule|workflow_run|workflow_call|release|repository_dispatch):/m);
    expect(onBlock(stg)).not.toMatch(/^  (push|pull_request|schedule|workflow_run):/m);
  });

  it("the production deploy job runs in the protected `production` environment, after verification", () => {
    const deploy = job(prod, "deploy");
    expect(deploy).toMatch(/environment:\n\s+name: production/);
    expect(deploy).toMatch(/needs: verify/);
    // The token appears only in steps of that job.
    expect(job(prod, "verify")).not.toMatch(/ANTIDEPLOY_TOKEN/);
  });

  it("requires a typed confirmation, a published (non-draft) release, and a tag that matches package.json", () => {
    const verify = job(prod, "verify");
    expect(verify).toMatch(/test "\$CONFIRM" = "deploy \$TAG to production"/);
    expect(verify).toMatch(/--json isDraft/);
    expect(verify).toMatch(/tag and package\.json version differ/);
  });

  it("checks variables, records the rollback target, builds from the tag commit, then verifies readiness and smoke", () => {
    const deploy = job(prod, "deploy");
    const order = ["deploy.mjs preflight", "deploy.mjs live", "build-upload.mjs --out", "deploy.mjs deploy", '"migrations":"ok"', "smoke.mjs"].map((s) => deploy.indexOf(s));
    for (const i of order) expect(i).toBeGreaterThan(0);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(deploy).toMatch(/--ref "\$\{\{ needs\.verify\.outputs\.commit \}\}"/);
  });

  it("staging acceptance runs in the `staging` environment and is read-only", () => {
    expect(job(stg, "acceptance")).toMatch(/environment:\n\s+name: staging/);
    expect(stg).toMatch(/smoke\.mjs/);
  });
});

describe("build provenance (C-7)", () => {
  let dir: string;
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "restora-prov-"));
    for (const [f, body] of [["RESTORA-Setup-9.9.9.exe", "setup bytes"], ["RESTORA-Portable-9.9.9.exe", "portable bytes"]]) fs.writeFileSync(path.join(dir, f), body);
    const sums = ["RESTORA-Setup-9.9.9.exe", "RESTORA-Portable-9.9.9.exe"].map((f) => `${createHash("sha256").update(fs.readFileSync(path.join(dir, f))).digest("hex")}  ${f}`);
    fs.writeFileSync(path.join(dir, "SHA256SUMS.txt"), `${sums.join("\n")}\n`);
  });
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("records commit, run, toolchain, lockfile hash and re-verified artifact hashes; no secret value", () => {
    const env = { GITHUB_SHA: "a".repeat(40), GITHUB_REPOSITORY: "owner/restora", GITHUB_RUN_ID: "123", GITHUB_RUN_ATTEMPT: "1", GITHUB_REF: "refs/tags/v9.9.9", RUNNER_OS: "Windows", ImageOS: "win25", ImageVersion: "20261110.1", CSC_LINK: "base64-cert-secret" };
    const p = buildProvenance(path.join(dir, "SHA256SUMS.txt"), { env, root, now: new Date("2026-11-18T00:00:00Z"), npmVersion: "10.9.0" });
    expect(p.source.commit).toBe("a".repeat(40));
    expect(p.run?.url).toBe("https://github.com/owner/restora/actions/runs/123");
    expect(p.environment.image).toBe("win25 20261110.1");
    expect(p.lockfile.sha256).toBe(createHash("sha256").update(fs.readFileSync(path.join(root, "package-lock.json"))).digest("hex"));
    expect(p.toolchain.electronBuilder).toBe("26.15.3");
    expect(p.artifacts.map((a) => a.file)).toEqual(["RESTORA-Setup-9.9.9.exe", "RESTORA-Portable-9.9.9.exe"]);
    expect(p.signed).toBe(true);
    expect(JSON.stringify(p)).not.toContain("base64-cert-secret");
  });

  it("refuses when a listed file is missing or its bytes changed", () => {
    const bad = path.join(dir, "BAD.txt");
    fs.writeFileSync(bad, `${"0".repeat(64)}  RESTORA-Setup-9.9.9.exe\n`);
    expect(() => buildProvenance(bad, { env: {}, root, npmVersion: null })).toThrow(/does not match/);
    fs.writeFileSync(bad, `${"0".repeat(64)}  missing.exe\n`);
    expect(() => buildProvenance(bad, { env: {}, root, npmVersion: null })).toThrow(/missing/);
    expect(() => parseSums("not a sums line")).toThrow(/unreadable/);
    expect(() => parseSums("\n")).toThrow(/no file/);
    expect(lockedVersion({ packages: {} }, "x")).toBeNull();
  });
});

describe("Antideploy client (Phase J)", () => {
  type Call = { method: string; url: string; auth: string | null };
  const fakeFetch = (answers: Array<{ status: number; json: unknown }>, calls: Call[]) =>
    (async (url: string, init: { method: string; headers: Record<string, string> }) => {
      calls.push({ method: init.method, url, auth: init.headers.authorization ?? null });
      const a = answers.shift();
      if (!a) throw new Error("unexpected call");
      return { status: a.status, json: async () => a.json } as unknown as Response;
    }) as unknown as typeof fetch;

  it("reads variable names from any list shape and reports the missing production ones", () => {
    expect(secretNames({ keys: ["B", "A"] })).toEqual(["A", "B"]);
    expect(secretNames({ secrets: [{ key: "X" }, { name: "Y" }] })).toEqual(["X", "Y"]);
    expect(secretNames(["Z"])).toEqual(["Z"]);
    expect(missingVariables(["AUTH_SECRET", "PUBLIC_BASE_URL", "RATE_LIMIT_STORE"])).toEqual([
      "RESTORA_DEPLOYMENT_ENVIRONMENT",
      "RESTORA_DATABASE_ENVIRONMENT",
      "PRODUCTION_DATABASE_HOST",
      "RESTORA_MIGRATION_TARGET",
      "RESTORA_PRE_MIGRATION_BACKUP",
    ]);
    expect(missingVariables(REQUIRED_PRODUCTION)).toEqual([]);
  });

  it("preflight refuses today's production variable set and never prints the token", async () => {
    const calls: Call[] = [];
    const logs: string[] = [];
    const c = client({ token: "adu_test_token_value", fetchImpl: fakeFetch([{ status: 200, json: { keys: ["AUTH_SECRET", "PUBLIC_BASE_URL", "RATE_LIMIT_STORE"] } }], calls), log: (s) => logs.push(s) });
    await expect(c.preflight("app-1")).rejects.toThrow(/RESTORA_DEPLOYMENT_ENVIRONMENT/);
    expect(calls[0]).toEqual({ method: "GET", url: "https://antideploy.com/api/v1/secrets?applicationId=app-1", auth: "Bearer adu_test_token_value" });
    expect(logs.join("\n")).not.toContain("adu_test_token_value");
  });

  it("finds the rollback target and watches a deploy to success or failure", async () => {
    expect(liveDeploymentId({ deployments: [{ id: "d3", status: "failed" }, { id: "d2", status: "succeeded" }] })).toBe("d2");
    // The platform's list says "live" for the deployment serving now (2026-11-28); it wins over an older "succeeded".
    expect(liveDeploymentId({ deployments: [{ id: "d5", status: "failed" }, { id: "d4", status: "live" }, { id: "d2", status: "succeeded" }] })).toBe("d4");
    const ok = client({ token: "t", sleep: async () => {}, log: () => {}, fetchImpl: fakeFetch([{ status: 202, json: { taskId: "task-9" } }, { status: 200, json: { status: "building" } }, { status: 200, json: { status: "succeeded" } }], []) });
    const archive = path.join(os.tmpdir(), `restora-upload-test-${process.pid}.tgz`);
    fs.writeFileSync(archive, "x");
    try {
      await expect(ok.deploy("app-1", archive)).resolves.toEqual({ status: "succeeded", taskId: "task-9" });
      const bad = client({ token: "t", sleep: async () => {}, log: () => {}, fetchImpl: fakeFetch([{ status: 202, json: { taskId: "t2" } }, { status: 200, json: { status: "failed", failedStep: "migrate", error: "REFUSED" } }], []) });
      await expect(bad.deploy("app-1", archive)).rejects.toThrow(/failed at step migrate: REFUSED/);
      const refused = client({ token: "t", sleep: async () => {}, log: () => {}, fetchImpl: fakeFetch([{ status: 402, json: { error: "live_app_limit" } }], []) });
      await expect(refused.deploy("app-1", archive)).rejects.toThrow(DeployError);
    } finally {
      fs.rmSync(archive, { force: true });
    }
  });

  it("refuses to start without a token", () => {
    const saved = process.env.ANTIDEPLOY_TOKEN;
    delete process.env.ANTIDEPLOY_TOKEN;
    try {
      expect(() => client()).toThrow(/ANTIDEPLOY_TOKEN is not set/);
    } finally {
      if (saved !== undefined) process.env.ANTIDEPLOY_TOKEN = saved;
    }
  });
});

describe("smoke test after a production deploy", () => {
  const quiet = () => {};
  it("passes when every outside check passes", async () => {
    const orig = console.log; console.log = quiet;
    try {
      await expect(smokeAfterDeploy("https://site.example", "d4", { run: async () => [{ name: "a", ok: true }, { name: "b", ok: true }] })).resolves.toBe(2);
    } finally { console.log = orig; }
  });
  it("a failed check fails the deploy step and names the rollback target", async () => {
    const orig = console.log; console.log = quiet;
    try {
      await expect(smokeAfterDeploy("https://site.example", "d4", { run: async () => [{ name: "a", ok: true }, { name: "b", ok: false, detail: "500" }] }))
        .rejects.toThrow(/1 smoke check\(s\) failed\. Decide whether to roll back to d4/);
    } finally { console.log = orig; }
  });
});

describe("an upload records the commit it was built from", () => {
  it("reads it from upload-manifest.json next to the archive, and is null without one", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "restora-lineage-"));
    const archive = path.join(dir, "restora-upload.tgz");
    fs.writeFileSync(archive, "x");
    expect(uploadSourceCommit(archive)).toBeNull();
    fs.writeFileSync(path.join(dir, "upload-manifest.json"), JSON.stringify({ source: `commit ${"a".repeat(40)}` }));
    expect(uploadSourceCommit(archive)).toBe("a".repeat(40));
  });
});

