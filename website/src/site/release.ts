/**
 * RESTORA Desktop release information for the public website.
 *
 * - What exists comes from release-manifest.json, generated from the real build
 *   output by the restaurant app's `node scripts/site/release-manifest.mjs`
 *   (version, file, size, SHA-256) and copied here. Nothing is typed in by hand
 *   except `verified`.
 * - `verified` is set to true only for a build that has passed the release checks
 *   (clean install, upgrade from the previous version, data preserved). An
 *   unverified build is never offered for download, even when it is hosted.
 * - Where it is hosted comes from RESTORA_DOWNLOAD_BASE_URL (server-side env,
 *   e.g. https://github.com/<owner>/<repo>/releases/download/v1.0.0). Until it
 *   is set, the site says the download is not published instead of linking to
 *   a file that does not exist.
 *
 * Visitors download through /download/<target>, a redirect route, so the host
 * can change without touching any page.
 *
 * Local development only (`next dev`, no release host configured): the route
 * streams a file from RESTORA_LOCAL_ARTIFACT_DIR so the download flow can be
 * tested end to end. Production builds never read the local filesystem.
 */
import fs from "node:fs";
import path from "node:path";
import manifest from "./release-manifest.json";

export type Artifact = { file: string; bytes: number; sha256: string; builtAt: string };
type Manifest = {
  version: string;
  generatedAt: string;
  verified: boolean;
  windows: { installer: Artifact | null; portable: Artifact | null };
};

const m = manifest as Manifest;

export const release = { version: m.version, generatedAt: m.generatedAt, verified: m.verified === true };

/** Download targets, keyed by the /download/<key> route. RESTORA Desktop is a Windows application. */
export const TARGETS = {
  windows: { label: "Windows installer", artifact: m.windows.installer },
  "windows-portable": { label: "Windows portable", artifact: m.windows.portable },
} as const;
export type TargetKey = keyof typeof TARGETS;

export function downloadBase(): string | null {
  const base = process.env.RESTORA_DOWNLOAD_BASE_URL?.trim();
  if (!base) return null;
  try {
    const u = new URL(base);
    if (u.protocol !== "https:" && !(u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1"))) return null;
    if (u.username || u.password) return null; // never publish credentials in a link
    return base.replace(/\/+$/, "");
  } catch {
    return null;
  }
}

/** The artifact URL for a target, or null when it is not built, not verified or not published. */
export function artifactUrl(key: TargetKey): string | null {
  const base = downloadBase();
  const a = TARGETS[key].artifact;
  return release.verified && base && a ? `${base}/${encodeURIComponent(a.file)}` : null;
}

/**
 * The local build output for a target, only under `next dev` with no release
 * host configured and RESTORA_LOCAL_ARTIFACT_DIR set; null in production, in tests
 * and when the target is not built.
 */
export function localArtifactPath(key: TargetKey): string | null {
  const dir = process.env.RESTORA_LOCAL_ARTIFACT_DIR?.trim();
  if (process.env.NODE_ENV !== "development" || downloadBase() || !dir) return null;
  const a = TARGETS[key].artifact;
  return a ? path.join(dir, path.basename(a.file)) : null;
}

export type TargetStatus = { key: TargetKey; label: string; artifact: Artifact | null; available: boolean; href: string };

export function targetStatus(key: TargetKey): TargetStatus {
  const t = TARGETS[key];
  const local = localArtifactPath(key);
  const available = artifactUrl(key) !== null || (local !== null && fs.existsSync(local));
  return { key, label: t.label, artifact: t.artifact, available, href: `/download/${key}` };
}

export const formatSize = (bytes: number) => `${Math.round(bytes / 1048576)} MB`;

/** Everything the download UI needs, resolved on the server. */
export function downloadState() {
  return {
    version: release.version,
    verified: release.verified,
    windows: targetStatus("windows"),
    portable: targetStatus("windows-portable"),
  };
}
