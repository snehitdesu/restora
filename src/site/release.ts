/**
 * RESTORA Desktop release information for the public website.
 *
 * - What exists comes from release-manifest.json, generated from the real build
 *   output by the restaurant app's `node scripts/site/release-manifest.mjs`
 *   (version, file, size, SHA-256) and copied here. Nothing is typed in by hand
 *   except `verified`.
 * - `verified` is set to true only for a build that has passed the release checks
 *   (clean install, upgrade from the previous version, data preserved). An
 *   unverified build is offered only when the manifest's `unverifiedTestBuild`
 *   says so (the owner's decision), and then every page labels it an unverified
 *   test build with its known limits; `verified` stays false.
 * - Where it is hosted comes from RESTORA_DOWNLOAD_BASE_URL (server-side env,
 *   e.g. https://github.com/<owner>/<repo>/releases/download/v1.0.0), or, when
 *   that is unset, from a private release bucket attached to the server
 *   (releaseBucket): the visitor gets a short-lived signed link to the one file.
 *   With neither, the site says the download is not published instead of
 *   linking to a file that does not exist.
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
import { presignS3Url, type S3Credentials } from "./s3presign";

export type Artifact = { file: string; bytes: number; sha256: string; builtAt: string };
type Manifest = {
  version: string;
  generatedAt: string;
  verified: boolean;
  /**
   * An UNVERIFIED build the owner chose to offer for testing anyway: it stays `verified: false` and every page labels
   * it as an unverified test build with its known limits. Only the listed targets are offered.
   */
  unverifiedTestBuild?: { offered: boolean; targets: string[]; knownLimits: string[] };
  windows: { installer: Artifact | null; portable: Artifact | null };
};

const m = manifest as Manifest;
const verified = m.verified === true;
const testBuild = !verified && m.unverifiedTestBuild?.offered === true;

export const release = {
  version: m.version,
  generatedAt: m.generatedAt,
  verified,
  /** True only for an unverified build offered as a labelled test build (never together with `verified`). */
  testBuild,
  knownLimits: testBuild ? [...(m.unverifiedTestBuild?.knownLimits ?? [])] : [],
};

/** Download targets, keyed by the /download/<key> route. RESTORA Desktop is a Windows application. */
export const TARGETS = {
  windows: { label: "Windows installer", artifact: m.windows.installer },
  "windows-portable": { label: "Windows portable", artifact: m.windows.portable },
} as const;
export type TargetKey = keyof typeof TARGETS;

/** A verified build offers every built target; an unverified test build only the targets it lists; otherwise none. */
export function offered(key: TargetKey): boolean {
  if (!TARGETS[key].artifact) return false;
  return verified || (testBuild && (m.unverifiedTestBuild?.targets ?? []).includes(key));
}

/**
 * The release bucket (S3-compatible, private), from the server's environment only: the variables the hosting
 * platform sets for an attached bucket. Never sent to the browser; visitors get a short-lived signed link to one file.
 * Used only when no RESTORA_DOWNLOAD_BASE_URL is set.
 */
export function releaseBucket(): (S3Credentials & { bucket: string }) | null {
  const e = process.env;
  const endpoint = e.AWS_ENDPOINT_URL_S3?.trim();
  const bucket = (e.BUCKET_NAME ?? e.S3_BUCKET)?.trim();
  const accessKeyId = e.AWS_ACCESS_KEY_ID?.trim();
  const secretAccessKey = e.AWS_SECRET_ACCESS_KEY?.trim();
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey || downloadBase()) return null;
  try {
    if (new URL(endpoint).protocol !== "https:") return null;
  } catch {
    return null;
  }
  return { endpoint, bucket, accessKeyId, secretAccessKey, region: e.AWS_REGION?.trim() || "auto", sessionToken: e.AWS_SESSION_TOKEN?.trim() || undefined };
}

/** Where a target's file lives in the release bucket: releases/<version>/<file>. */
export const bucketKey = (key: TargetKey) => `releases/${release.version}/${TARGETS[key].artifact!.file}`;

/** Seconds a signed download link stays valid. */
export const SIGNED_LINK_SECONDS = 600;

/** A short-lived signed link to an offered target in the release bucket, or null. Server-side only. */
export function signedArtifactUrl(key: TargetKey, now: Date = new Date()): string | null {
  const b = releaseBucket();
  const a = TARGETS[key].artifact;
  if (!b || !a || !offered(key)) return null;
  return presignS3Url(b, "GET", b.bucket, bucketKey(key), {
    expiresIn: SIGNED_LINK_SECONDS,
    now,
    query: { "response-content-disposition": `attachment; filename="${a.file}"` },
  });
}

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

/** The artifact URL for a target, or null when it is not built, not offered (verified or test build) or not published. */
export function artifactUrl(key: TargetKey): string | null {
  const base = downloadBase();
  const a = TARGETS[key].artifact;
  return offered(key) && base && a ? `${base}/${encodeURIComponent(a.file)}` : null;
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
  const available = artifactUrl(key) !== null || (offered(key) && releaseBucket() !== null) || (local !== null && fs.existsSync(local));
  return { key, label: t.label, artifact: t.artifact, available, href: `/download/${key}` };
}

export const formatSize = (bytes: number) => `${Math.round(bytes / 1048576)} MB`;

/** Everything the download UI needs, resolved on the server. */
export function downloadState() {
  return {
    version: release.version,
    verified: release.verified,
    testBuild: release.testBuild,
    windows: targetStatus("windows"),
    portable: targetStatus("windows-portable"),
  };
}

/**
 * What an installed RESTORA Desktop needs to offer its update button (served as /download/latest.json): the version and
 * the Windows installer's size and SHA-256, which the desktop checks before running it. Null when no installer is
 * published for download, so installed copies are never told about a version they cannot get.
 */
export function latestForDesktop(): { version: string; testBuild: boolean; windows: { file: string; bytes: number; sha256: string } } | null {
  const s = targetStatus("windows");
  if (!s.available || !s.artifact) return null;
  return { version: release.version, testBuild: release.testBuild, windows: { file: s.artifact.file, bytes: s.artifact.bytes, sha256: s.artifact.sha256 } };
}
