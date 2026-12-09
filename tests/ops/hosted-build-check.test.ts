/**
 * Roadmap G-03: the deploy builds the upload with the PostgreSQL client first (scripts/ops/hosted-build-check.mjs).
 * The real build takes minutes; these tests inject the command runner and check the contract: PRISMA_CLIENT=postgresql,
 * the SQLite client is restored even when the build fails, the borrowed node_modules link is removed (never recursively),
 * and deploy.mjs refuses to upload on failure unless explicitly skipped.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkHostedBuild, stageDirOf } from "../../scripts/ops/hosted-build-check.mjs";

type Call = { cmd: string; args: string[]; env?: NodeJS.ProcessEnv };

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hbc-"));
  const repo = path.join(root, "repo");
  const stage = path.join(root, "upload", "stage");
  fs.mkdirSync(path.join(repo, "node_modules", "marker"), { recursive: true });
  fs.writeFileSync(path.join(repo, "node_modules", "marker", "keep.txt"), "must survive");
  fs.mkdirSync(stage, { recursive: true });
  fs.writeFileSync(path.join(stage, "package.json"), "{}");
  return { root, repo, stage };
}

const runner = (buildStatus: number, out = "") => {
  const calls: Call[] = [];
  const run = (cmd: string, args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv }) => {
    calls.push({ cmd, args, env: opts.env });
    return args[1] === "build" ? { status: buildStatus, stdout: out, stderr: "" } : { status: 0, stdout: "", stderr: "" };
  };
  return { calls, run };
};

describe("hosted-build check", () => {
  it("builds with PRISMA_CLIENT=postgresql, then restores the SQLite client and removes the borrowed link", () => {
    const f = fixture();
    const r = runner(0);
    const res = checkHostedBuild({ stage: f.stage, repo: f.repo, run: r.run, log: () => undefined });
    expect(res.ok).toBe(true);
    expect(r.calls[0]).toMatchObject({ cmd: "npm", args: ["run", "build"] });
    expect(r.calls[0].env?.PRISMA_CLIENT).toBe("postgresql");
    expect(r.calls.slice(1).map((c) => c.args.join(" "))).toEqual([expect.stringMatching(/prisma[\\/]build[\\/]index\.js generate$/), expect.stringMatching(/ensure-sqlite-client\.mjs$/)]);
    expect(fs.existsSync(path.join(f.stage, "node_modules"))).toBe(false);
    expect(fs.readFileSync(path.join(f.repo, "node_modules", "marker", "keep.txt"), "utf8")).toBe("must survive");
  });

  it("a failed build is reported, and the SQLite client is still restored", () => {
    const f = fixture();
    const r = runner(1, "./src/x.ts:1:1\nType error: Property 'syncOperation' does not exist\n");
    const logs: string[] = [];
    const res = checkHostedBuild({ stage: f.stage, repo: f.repo, run: r.run, log: (s: string) => logs.push(s) });
    expect(res.ok).toBe(false);
    expect(logs.join("\n")).toMatch(/FAILED[\s\S]*syncOperation/);
    expect(r.calls).toHaveLength(3);
    expect(fs.readFileSync(path.join(f.repo, "node_modules", "marker", "keep.txt"), "utf8")).toBe("must survive");
  });

  it("a build stopped by the system (low memory) is reported as stopped, not as a code error", () => {
    const f = fixture();
    const logs: string[] = [];
    const run = (_cmd: string, args: string[]) => (args[1] === "build" ? { status: null, signal: "SIGKILL", stdout: "", stderr: "" } : { status: 0, stdout: "", stderr: "" });
    const res = checkHostedBuild({ stage: f.stage, repo: f.repo, run, log: (s: string) => logs.push(s) });
    expect(res).toMatchObject({ ok: false, killed: true });
    const text = logs.join(" | ");
    expect(text).toMatch(/STOPPED \(SIGKILL\)[\s\S]*not a code error/);
    expect(text).not.toMatch(/FAILED/);
  });

  it("finds the stage from an upload folder, an archive path or the stage itself; refuses a folder that is not an upload", () => {
    expect(stageDirOf("/x/upload-abc/restora-upload.tgz")).toBe(path.resolve("/x/upload-abc/stage"));
    expect(stageDirOf("/x/upload-abc")).toBe(path.resolve("/x/upload-abc/stage"));
    expect(stageDirOf("/x/upload-abc/stage")).toBe(path.resolve("/x/upload-abc/stage"));
    const f = fixture();
    fs.rmSync(path.join(f.stage, "package.json"));
    expect(() => checkHostedBuild({ stage: f.stage, repo: f.repo, run: runner(0).run, log: () => undefined })).toThrow(/no upload stage/);
  });

  it("deploy.mjs runs it before uploading and refuses on failure unless --skip-hosted-build-check", () => {
    const src = fs.readFileSync(path.join(process.cwd(), "deploy/antideploy/deploy.mjs"), "utf8");
    const check = src.indexOf("checkHostedBuild(");
    expect(check).toBeGreaterThan(0);
    expect(check).toBeLessThan(src.indexOf("c.deploy(app, archive)"));
    expect(src).toMatch(/refused: the upload does not build with the PostgreSQL client/);
    expect(src).toMatch(/refused: the hosted-build check was stopped/);
    expect(src).toMatch(/--skip-hosted-build-check/);
  });
});
