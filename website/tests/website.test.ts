/**
 * RESTORA website guards:
 *  - independence: the site never imports the restaurant app, a database client or a server module;
 *  - downloads: only a verified, hosted build is ever linked, never with credentials or over plain HTTP;
 *  - content: every screenshot exists, copy offers nothing RESTORA Desktop defers, and the brand and style rules hold
 *    (RESTORA only, no em / en dashes, no secrets).
 */
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MODULES, INTEGRATIONS, SOLUTIONS } from "@/site/content";
import { SCREENS } from "@/site/screens";

const root = path.resolve(__dirname, "..");
const walk = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
const sources = walk(path.join(root, "src")).filter((f) => /\.(tsx?|css)$/.test(f));
const rel = (f: string) => path.relative(root, f).replace(/\\/g, "/");

describe("independence from the restaurant app", () => {
  it("imports only its own modules, Next, React and Node built-ins", () => {
    for (const f of sources.filter((x) => /\.tsx?$/.test(x))) {
      const text = fs.readFileSync(f, "utf8");
      for (const m of text.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)) {
        const spec = m[1];
        const ok =
          spec.startsWith("@/") ||
          spec.startsWith("./") ||
          spec.startsWith("node:") ||
          /^(next|react|react-dom)(\/|$)/.test(spec) ||
          (spec.startsWith("../") && path.resolve(path.dirname(f), spec).startsWith(path.join(root, "src")));
        expect(ok, `${rel(f)} imports ${spec}`).toBe(true);
      }
    }
  });

  it("depends on no database client or restaurant server code", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    const deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
    expect(deps.filter((d) => /prisma|pg$|sqlite|electron|bcrypt/.test(d))).toEqual([]);
    for (const f of sources) expect(fs.readFileSync(f, "utf8"), rel(f)).not.toMatch(/@prisma|server\/(services|db|api)|\/api\/|href="\/login"/); // no app to sign in to
  });
});

describe("downloads", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.doUnmock("../src/site/release-manifest.json");
    vi.resetModules();
  });
  const load = () => import("@/site/release");
  const verified = async () => {
    const real = JSON.parse(fs.readFileSync(path.join(root, "src/site/release-manifest.json"), "utf8"));
    vi.doMock("../src/site/release-manifest.json", () => ({ default: { ...real, verified: true } }));
    return load();
  };

  it("never links the current manifest's build: it is not verified", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("RESTORA_DOWNLOAD_BASE_URL", "https://downloads.example.com/restora/v1");
    const r = await load();
    expect(r.release.verified).toBe(false);
    expect(r.artifactUrl("windows")).toBeNull();
    expect(r.targetStatus("windows").available).toBe(false);
    expect(r.targetStatus("windows-portable").available).toBe(false);
  });

  it("offers nothing to download until a release host is configured, even when verified", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("RESTORA_DOWNLOAD_BASE_URL", "");
    const r = await verified();
    expect(r.downloadBase()).toBeNull();
    expect(r.artifactUrl("windows")).toBeNull();
    expect(r.targetStatus("windows").available).toBe(false);
    expect(r.targetStatus("windows").href).toBe("/download/windows");
    expect(r.targetStatus("windows-portable").href).toBe("/download/windows-portable");
  });

  it("links a verified build's files under the configured host", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("RESTORA_DOWNLOAD_BASE_URL", "https://downloads.example.com/restora/v1/");
    const r = await verified();
    const win = r.TARGETS.windows.artifact!;
    expect(r.artifactUrl("windows")).toBe(`https://downloads.example.com/restora/v1/${encodeURIComponent(win.file)}`);
    expect(r.targetStatus("windows").available).toBe(true);
    expect(Object.keys(r.TARGETS)).toEqual(["windows", "windows-portable"]); // a Windows product: no macOS target
  });

  it("refuses insecure hosts and URLs carrying credentials", async () => {
    for (const bad of ["http://downloads.example.com", "https://user:secret@downloads.example.com", "ftp://x", "not a url"]) {
      vi.stubEnv("RESTORA_DOWNLOAD_BASE_URL", bad);
      vi.resetModules();
      expect((await load()).downloadBase(), bad).toBeNull();
    }
    vi.stubEnv("RESTORA_DOWNLOAD_BASE_URL", "http://localhost:8099");
    vi.resetModules();
    expect((await load()).downloadBase()).toBe("http://localhost:8099");
  });

  it("serves local builds only under next dev, with no release host and a local folder set", async () => {
    vi.stubEnv("RESTORA_DOWNLOAD_BASE_URL", "");
    vi.stubEnv("RESTORA_LOCAL_ARTIFACT_DIR", path.join(root, "artifacts"));
    for (const env of ["production", "test"]) {
      vi.stubEnv("NODE_ENV", env);
      vi.resetModules();
      const r = await load();
      expect(r.localArtifactPath("windows"), env).toBeNull();
    }
    vi.stubEnv("NODE_ENV", "development");
    vi.resetModules();
    let r = await load();
    expect(r.localArtifactPath("windows")).toBe(path.join(root, "artifacts", r.TARGETS.windows.artifact!.file));
    vi.stubEnv("RESTORA_LOCAL_ARTIFACT_DIR", "");
    vi.resetModules();
    r = await load();
    expect(r.localArtifactPath("windows")).toBeNull();
  });

  it("records real checksums", async () => {
    const r = await load();
    for (const t of Object.values(r.TARGETS)) if (t.artifact) expect(t.artifact.sha256).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("content", () => {
  it("uses only screenshots that exist", () => {
    for (const s of Object.values(SCREENS)) expect(fs.existsSync(path.join(root, "public", s.src)), s.src).toBe(true);
    for (const m of MODULES) for (const s of m.screens) expect(SCREENS[s], `${m.slug}: ${s}`).toBeTruthy();
  });

  it("links related modules that exist", () => {
    const slugs = new Set(MODULES.map((m) => m.slug));
    for (const m of MODULES) for (const r of m.related) expect(slugs.has(r), `${m.slug} -> ${r}`).toBe(true);
    for (const s of SOLUTIONS) for (const r of s.modules) expect(slugs.has(r)).toBe(true);
  });

  it("never labels a planned integration as live", () => {
    for (const i of INTEGRATIONS) if (i.status.includes("planned")) expect(i.status).not.toContain("live");
  });

  it("offers nothing RESTORA Desktop defers (the release notes may list them as not included)", () => {
    const deferred = /QR ordering|scan(s|ned)? the (table|QR)|captain app|manager app|RESTORA Web(?!site)|payment gateway|online payment|Razorpay|webhook|cloud sync|guest-(menu|cart)/i;
    for (const f of sources.filter((x) => !rel(x).endsWith("resources/release-notes/page.tsx"))) {
      const text = fs.readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, ""); // comments may explain what is excluded
      expect(text.match(deferred)?.[0] ?? null, rel(f)).toBeNull();
    }
  });

  it("keeps public copy on brand: RESTORA only, no em or en dashes", () => {
    for (const f of sources) {
      const text = fs.readFileSync(f, "utf8");
      expect(/aharos/i.test(text), `${rel(f)} mentions the internal working name`).toBe(false);
      expect(/[–—]/.test(text), `${rel(f)} contains an em or en dash`).toBe(false);
    }
  });

  it("keeps the site free of server secrets", () => {
    for (const f of sources) expect(fs.readFileSync(f, "utf8")).not.toMatch(/AUTH_SECRET|DATABASE_URL|INTEGRATION_SECRETS_KEY|rzp_live_|PAYMENT_WEBHOOK_SECRET/);
  });
});
