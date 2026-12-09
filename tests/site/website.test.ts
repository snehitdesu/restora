/**
 * Public website guards (the website lives in the restaurant app, src/site + src/app/(site); ported from website/):
 *  - separation: site code never imports a database client or restaurant server code, and never links the sign-in;
 *  - downloads: only a verified build, or one the owner offers as a labelled unverified test build, is ever linked,
 *    and only when hosted; never with credentials or over plain HTTP; a private bucket gives short-lived signed links;
 *  - content: every screenshot exists, copy offers nothing RESTORA Desktop defers, and the brand and style rules hold
 *    (RESTORA only, no em / en dashes, no secrets).
 */
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MODULES, INTEGRATIONS, SOLUTIONS } from "@/site/content";
import { SCREENS } from "@/site/screens";

const root = process.cwd();
const walk = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
const siteDirs = [path.join(root, "src", "site"), path.join(root, "src", "app", "(site)")];
const sources = siteDirs.flatMap(walk).filter((f) => /\.(tsx?|css)$/.test(f));
/** Compares x.y.z[-rc.n] versions; a pre-release sorts before its final release. */
function compareVersions(a: string, b: string): number {
  const parse = (v: string) => {
    const [core, pre] = v.split("-");
    const n = pre ? Number(pre.replace(/^\D+/, "")) : Infinity;
    return [...core.split(".").map(Number), n];
  };
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < pa.length; i++) if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1;
  return 0;
}
const rel = (f: string) => path.relative(root, f).replace(/\\/g, "/");

describe("separation from the restaurant app", () => {
  // In the combined app "@/" is the whole restaurant app, server code included, so only the site's own modules and the
  // one shared UI primitive may be imported (the standalone website allowed "@/" because there it was the site itself).
  it("site code imports only its own modules, Next, React and Node built-ins", () => {
    for (const f of sources.filter((x) => /\.tsx?$/.test(x))) {
      const text = fs.readFileSync(f, "utf8");
      for (const m of text.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)) {
        const spec = m[1];
        const local = spec.startsWith("./") || spec.startsWith("../") ? path.resolve(path.dirname(f), spec) : null;
        const ok =
          spec.startsWith("@/site/") ||
          spec === "@/components/ui/ScrollRegion" ||
          spec.startsWith("node:") ||
          /^(next|react|react-dom)(\/|$)/.test(spec) ||
          (local !== null && siteDirs.some((d) => local.startsWith(d + path.sep)));
        expect(ok, `${rel(f)} imports ${spec}`).toBe(true);
      }
    }
  });

  it("site code depends on no database client or restaurant server code, and never links the sign-in", () => {
    for (const f of sources) expect(fs.readFileSync(f, "utf8"), rel(f)).not.toMatch(/@prisma|server\/(services|db|api)|\/api\/|href="\/login"/);
  });
});

describe("downloads", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.doUnmock("@/site/release-manifest.json");
    vi.resetModules();
  });
  const load = () => import("@/site/release");
  const verified = async () => {
    const real = JSON.parse(fs.readFileSync(path.join(root, "src/site/release-manifest.json"), "utf8"));
    vi.doMock("@/site/release-manifest.json", () => ({ default: { ...real, verified: true } }));
    return load();
  };

  it("the current build is NOT verified: it is offered only as a labelled test build, Windows installer only, with its limits", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("RESTORA_DOWNLOAD_BASE_URL", "https://downloads.example.com/restora/v1");
    const r = await load();
    expect(r.release.verified).toBe(false);
    expect(r.release.testBuild).toBe(true);
    expect(r.release.knownLimits.join(" ")).toMatch(/not passed release verification/);
    expect(r.artifactUrl("windows")).toBe(`https://downloads.example.com/restora/v1/${encodeURIComponent(r.TARGETS.windows.artifact!.file)}`);
    expect(r.targetStatus("windows").available).toBe(true);
    expect(r.offered("windows-portable")).toBe(false); // not uploaded, never linked
    expect(r.targetStatus("windows-portable").available).toBe(false);
    expect(r.downloadState()).toMatchObject({ verified: false, testBuild: true });
  });

  it("an unverified build without the owner's test-build decision is never linked", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("RESTORA_DOWNLOAD_BASE_URL", "https://downloads.example.com/restora/v1");
    const real = JSON.parse(fs.readFileSync(path.join(root, "src/site/release-manifest.json"), "utf8"));
    vi.doMock("@/site/release-manifest.json", () => ({ default: { ...real, unverifiedTestBuild: undefined } }));
    const r = await load();
    expect([r.release.verified, r.release.testBuild]).toEqual([false, false]);
    expect(r.artifactUrl("windows")).toBeNull();
    expect(r.targetStatus("windows").available).toBe(false);
  });

  it("the offered installer is the recorded rc.10 build (size and SHA-256)", async () => {
    const r = await load();
    expect(r.release.version).toBe("1.0.0-rc.10");
    expect(r.TARGETS.windows.artifact).toMatchObject({ file: "RESTORA-Setup-1.0.0-rc.10.exe", bytes: 140813078, sha256: "55993be28ec2c561ed345ed15de1371c7979c37e0ea8f6184eb18a685215462e" });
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

  it("signs S3 links exactly as AWS does (Signature V4 reference vector)", async () => {
    const { presignS3Url } = await import("@/site/s3presign");
    // https://docs.aws.amazon.com/AmazonS3/latest/API/sigv4-query-string-auth.html (example presigned GET).
    const url = presignS3Url(
      { endpoint: "https://examplebucket.s3.amazonaws.com", region: "us-east-1", accessKeyId: "AKIAIOSFODNN7EXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY" },
      "GET", null, "test.txt", { expiresIn: 86400, now: new Date("2013-05-24T00:00:00Z") },
    );
    expect(new URL(url).searchParams.get("X-Amz-Signature")).toBe("aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404");
  });

  it("a private release bucket gives a short-lived signed link to the offered file only, with no secret in it", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("RESTORA_DOWNLOAD_BASE_URL", "");
    vi.stubEnv("AWS_ENDPOINT_URL_S3", "https://storage.example.net");
    vi.stubEnv("AWS_REGION", "auto");
    vi.stubEnv("AWS_ACCESS_KEY_ID", "AKIDEXAMPLEONLY");
    vi.stubEnv("AWS_SECRET_ACCESS_KEY", "test-secret-never-in-a-link");
    vi.stubEnv("BUCKET_NAME", "app.restora-download");
    const r = await load();
    const now = new Date("2026-11-02T10:00:00Z");
    const url = new URL(r.signedArtifactUrl("windows", now)!);
    expect(`${url.origin}${url.pathname}`).toBe("https://storage.example.net/app.restora-download/releases/1.0.0-rc.10/RESTORA-Setup-1.0.0-rc.10.exe");
    expect(url.searchParams.get("X-Amz-Expires")).toBe(String(r.SIGNED_LINK_SECONDS));
    expect(r.SIGNED_LINK_SECONDS).toBeLessThanOrEqual(900);
    expect(url.searchParams.get("response-content-disposition")).toBe('attachment; filename="RESTORA-Setup-1.0.0-rc.10.exe"');
    expect(url.href).not.toContain("test-secret-never-in-a-link");
    expect(r.signedArtifactUrl("windows-portable", now)).toBeNull();
    expect(r.targetStatus("windows").available).toBe(true);
    expect(r.targetStatus("windows-portable").available).toBe(false);
    // A configured public host wins; an http endpoint is refused.
    vi.stubEnv("AWS_ENDPOINT_URL_S3", "http://storage.example.net");
    vi.resetModules();
    expect((await load()).signedArtifactUrl("windows", now)).toBeNull();
  });

  it("the not-published fallback redirects with a relative Location, never an absolute internal host", async () => {
    // Found on the live deployment: behind the hosting proxy the request URL is the container's internal address
    // (localhost:3000), so a Location built from it sent visitors to a host that does not exist for them.
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("RESTORA_DOWNLOAD_BASE_URL", "");
    const { GET } = await import("@/app/(site)/download/[target]/route");
    const { NextRequest } = await import("next/server");
    const res = await GET(new NextRequest("https://localhost:3000/download/windows-portable"), { params: Promise.resolve({ target: "windows-portable" }) });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/download?unavailable=windows-portable");
    expect((await GET(new NextRequest("https://localhost:3000/download/nope"), { params: Promise.resolve({ target: "nope" }) })).status).toBe(404);
  });

  it("/download/latest.json tells installed desktops the published version and installer checksum, or 404", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("RESTORA_DOWNLOAD_BASE_URL", "");
    const { GET } = await import("@/app/(site)/download/[target]/route");
    const { NextRequest } = await import("next/server");
    const ask = () => GET(new NextRequest("https://localhost:3000/download/latest.json"), { params: Promise.resolve({ target: "latest.json" }) });
    expect((await ask()).status).toBe(404); // nothing published: installed copies are not told about it
    vi.stubEnv("RESTORA_DOWNLOAD_BASE_URL", "https://downloads.example.net/r");
    vi.resetModules();
    const fresh = await import("@/app/(site)/download/[target]/route");
    const res = await fresh.GET(new NextRequest("https://localhost:3000/download/latest.json"), { params: Promise.resolve({ target: "latest.json" }) });
    expect(res.status).toBe(200);
    const r = await load();
    const a = r.TARGETS.windows.artifact!;
    expect(await res.json()).toEqual({ version: r.release.version, testBuild: r.release.testBuild, windows: { file: a.file, bytes: a.bytes, sha256: a.sha256 } });
  });

  // The website advertises the release the owner approved, which may be older
  // than the candidate in package.json (rc.5 is advertised while newer code is unreleased).
  // It must never advertise a version the source has not reached, and every
  // checksum it shows must come from a committed verification record.
  it("advertises an approved, recorded release no newer than the source", async () => {
    const r = await load();
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    expect(compareVersions(r.release.version, pkg.version), `${r.release.version} vs ${pkg.version}`).toBeLessThanOrEqual(0);
    const records = fs
      .readdirSync(path.join(root, "docs"))
      .filter((f) => /^desktop-release-.+\.md$/.test(f))
      .map((f) => fs.readFileSync(path.join(root, "docs", f), "utf8"))
      .join("\n");
    for (const t of Object.values(r.TARGETS)) {
      if (!t.artifact) continue;
      expect(t.artifact.file).toContain(r.release.version);
      expect(t.artifact.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(records, `${t.artifact.file} has no verification record in docs/`).toContain(t.artifact.sha256);
    }
  });

  it("orders release versions, pre-releases before the final release", () => {
    expect(compareVersions("1.0.0-rc.2", "1.0.0-rc.3")).toBeLessThan(0);
    expect(compareVersions("1.0.0-rc.10", "1.0.0-rc.9")).toBeGreaterThan(0);
    expect(compareVersions("1.0.0-rc.3", "1.0.0")).toBeLessThan(0);
    expect(compareVersions("1.0.1", "1.0.0")).toBeGreaterThan(0);
    expect(compareVersions("1.0.0-rc.3", "1.0.0-rc.3")).toBe(0);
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
      expect(/aharos/i.test(text.replace(/AHAROS_(STANDALONE|DESKTOP)/g, "")), `${rel(f)} mentions the internal working name`).toBe(false);
      expect(/[–—]/.test(text), `${rel(f)} contains an em or en dash`).toBe(false);
    }
  });

  it("keeps the site free of server secrets", () => {
    for (const f of sources) expect(fs.readFileSync(f, "utf8")).not.toMatch(/AUTH_SECRET|DATABASE_URL|INTEGRATION_SECRETS_KEY|rzp_live_|PAYMENT_WEBHOOK_SECRET/);
  });
});
