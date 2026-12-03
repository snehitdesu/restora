/**
 * RESTORA Desktop updates: "is there a newer version, and get me its installer, checked".
 *
 * - The website publishes `<origin>/download/latest.json` from its release manifest: version, installer size and
 *   SHA-256. The desktop asks for it (nothing about the restaurant is sent) and compares versions.
 * - Installing is always a person's choice (Owner, from the banner or the RESTORA menu): never automatic, so an update
 *   cannot start in the middle of service.
 * - The installer is downloaded from `<origin>/download/windows`, and run ONLY if its size and SHA-256 match the
 *   published values (the installer is not code-signed yet, so this is what proves it is ours and complete).
 *
 * Pure helpers here; main.ts wires them to the menu, the window and the backup.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const DEFAULT_UPDATE_ORIGIN = "https://restora-app.antideploy.app";
/** First check shortly after start (not during startup work), then every 6 hours while RESTORA is open. */
export const FIRST_CHECK_DELAY_MS = 2 * 60_000;
export const CHECK_INTERVAL_MS = 6 * 60 * 60_000;
const MAX_INSTALLER_BYTES = 1024 * 1024 * 1024;

export type LatestRelease = { version: string; testBuild: boolean; installer: { url: string; file: string; bytes: number; sha256: string } };

type Parsed = { major: number; minor: number; patch: number; pre: (string | number)[] };
function parseVersion(v: string): Parsed | null {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(v.trim());
  if (!m) return null;
  const pre = m[4] ? m[4].split(".").map((p) => (/^\d+$/.test(p) ? Number(p) : p)) : [];
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), pre };
}

/** Semantic-version order (1.0.0-rc.9 < 1.0.0-rc.10 < 1.0.0). Unparseable versions compare as equal: never "newer". */
export function compareVersions(a: string, b: string): number {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) return 0;
  for (const k of ["major", "minor", "patch"] as const) if (x[k] !== y[k]) return x[k] < y[k] ? -1 : 1;
  if (!x.pre.length || !y.pre.length) return x.pre.length === y.pre.length ? 0 : x.pre.length ? -1 : 1;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    if (p === q) continue;
    if (typeof p === "number" && typeof q === "number") return p < q ? -1 : 1;
    if (typeof p === "number") return -1;
    if (typeof q === "number") return 1;
    return p < q ? -1 : 1;
  }
  return 0;
}

/** The update origin must be plain https (no credentials, path, query); anything else falls back to the default. */
export function updateOrigin(configured: unknown): string {
  if (typeof configured !== "string") return DEFAULT_UPDATE_ORIGIN;
  try {
    const u = new URL(configured);
    if (u.protocol !== "https:" || u.username || u.password || (u.pathname !== "/" && u.pathname !== "") || u.search || u.hash) return DEFAULT_UPDATE_ORIGIN;
    return u.origin;
  } catch {
    return DEFAULT_UPDATE_ORIGIN;
  }
}

/** Validates the website's answer. The installer address is always built from the origin, never taken from the body. */
export function parseLatest(body: unknown, origin: string): LatestRelease | null {
  if (!body || typeof body !== "object") return null;
  const b = body as { version?: unknown; testBuild?: unknown; windows?: { file?: unknown; bytes?: unknown; sha256?: unknown } | null };
  if (typeof b.version !== "string" || !parseVersion(b.version)) return null;
  const w = b.windows;
  if (!w || typeof w.file !== "string" || !/^RESTORA-Setup-[0-9A-Za-z.-]+\.exe$/.test(w.file)) return null;
  if (typeof w.bytes !== "number" || !Number.isInteger(w.bytes) || w.bytes <= 0 || w.bytes > MAX_INSTALLER_BYTES) return null;
  if (typeof w.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(w.sha256)) return null;
  return { version: b.version, testBuild: b.testBuild === true, installer: { url: `${origin}/download/windows`, file: w.file, bytes: w.bytes, sha256: w.sha256 } };
}

export async function fetchLatest(origin: string, fetchImpl: typeof fetch = fetch, timeoutMs = 15_000): Promise<LatestRelease | null> {
  const res = await fetchImpl(`${origin}/download/latest.json`, { signal: AbortSignal.timeout(timeoutMs), headers: { accept: "application/json" }, cache: "no-store" });
  if (!res.ok) return null;
  return parseLatest(await res.json(), origin);
}

/** A newer release than the running one, or null. */
export function newerRelease(current: string, latest: LatestRelease | null): LatestRelease | null {
  return latest && compareVersions(latest.version, current) > 0 ? latest : null;
}

export class UpdateVerificationError extends Error {}

/**
 * Downloads the installer to `<dir>/<file>` through a `.part` file and keeps it only if the size and SHA-256 match.
 * A file already there that matches is reused. Returns the verified path.
 */
export async function downloadInstaller(
  release: LatestRelease,
  dir: string,
  opts: { fetchImpl?: typeof fetch; onProgress?: (fraction: number) => void; timeoutMs?: number } = {},
): Promise<string> {
  const { installer } = release;
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, installer.file);
  if (fs.existsSync(target) && (await fileMatches(target, installer.bytes, installer.sha256))) return target;
  const part = `${target}.part`;
  fs.rmSync(part, { force: true });
  const res = await (opts.fetchImpl ?? fetch)(installer.url, { signal: AbortSignal.timeout(opts.timeoutMs ?? 30 * 60_000), redirect: "follow" });
  if (!res.ok || !res.body) throw new Error(`The download did not start (HTTP ${res.status}). Check the internet connection and try again.`);
  const hash = createHash("sha256");
  const out = fs.createWriteStream(part);
  let received = 0;
  try {
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > installer.bytes) throw new UpdateVerificationError("The download is larger than the published installer; it was discarded.");
      hash.update(value);
      if (!out.write(value)) await new Promise<void>((r) => out.once("drain", () => r()));
      opts.onProgress?.(received / installer.bytes);
    }
    await new Promise<void>((resolve, reject) => out.end((e?: Error | null) => (e ? reject(e) : resolve())));
  } catch (e) {
    out.destroy();
    fs.rmSync(part, { force: true });
    throw e;
  }
  const sha = hash.digest("hex");
  if (received !== installer.bytes || sha !== installer.sha256) {
    fs.rmSync(part, { force: true });
    throw new UpdateVerificationError("The downloaded installer does not match the published one (size or SHA-256); it was discarded and nothing was installed.");
  }
  fs.renameSync(part, target);
  return target;
}

export async function fileMatches(file: string, bytes: number, sha256: string): Promise<boolean> {
  try {
    if (fs.statSync(file).size !== bytes) return false;
    const hash = createHash("sha256");
    await new Promise<void>((resolve, reject) => fs.createReadStream(file).on("data", (c) => hash.update(c)).on("end", () => resolve()).on("error", reject));
    return hash.digest("hex") === sha256;
  } catch {
    return false;
  }
}

/** Arguments for the electron-builder NSIS installer: silent, same install location, start RESTORA when done. */
export const INSTALLER_ARGS = ["/S", "--updated", "--force-run"] as const;

/** Removes installers left by earlier updates (keeps the one for `keepFile`, if any). */
export function cleanOldInstallers(dir: string, keepFile?: string) {
  try {
    for (const f of fs.readdirSync(dir)) if (/^RESTORA-Setup-.*\.exe(\.part)?$/.test(f) && f !== keepFile) fs.rmSync(path.join(dir, f), { force: true });
  } catch {
    /* no folder yet */
  }
}

/** "Later" on the update pop-up hides it for this long (per version). */
export const SNOOZE_MS = 24 * 60 * 60_000;

/** Whether to show the update pop-up for `version` now: not while it was put off with "Later" less than a day ago. */
export function shouldPrompt(version: string, snooze: { snoozedVersion?: string; snoozedUntil?: string } | undefined, now: Date = new Date()): boolean {
  if (!snooze?.snoozedVersion || snooze.snoozedVersion !== version || !snooze.snoozedUntil) return true;
  const until = Date.parse(snooze.snoozedUntil);
  return !Number.isFinite(until) || now.getTime() >= until;
}
