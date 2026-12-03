/**
 * Local installation configuration (<appData>/Aharos/config.json — %APPDATA%\Aharos
 * on Windows, ~/Library/Application Support/Aharos on macOS) and the data
 * directory layout. Pure Node (no Electron) so it is unit-tested; secret
 * encryption is injected by the caller (Electron safeStorage: DPAPI on Windows,
 * the Keychain on macOS).
 */
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export type DataPaths = {
  root: string;
  config: string;
  dataDir: string;
  dbFile: string;
  backups: string;
  /** Automatic-backup health, read by the server (BACKUP_STATUS_FILE; desktop/main/backupSchedule.ts). */
  backupStatus: string;
  exports: string;
  logs: string;
  printSpool: string;
};

export function dataPaths(root: string): DataPaths {
  return {
    root,
    config: path.join(root, "config.json"),
    dataDir: path.join(root, "data"),
    dbFile: path.join(root, "data", "aharos.db"),
    backups: path.join(root, "backups"),
    backupStatus: path.join(root, "backup-status.json"),
    exports: path.join(root, "exports"),
    logs: path.join(root, "logs"),
    printSpool: path.join(root, "print-spool"),
  };
}

export function ensureDirs(p: DataPaths): void {
  for (const d of [p.root, p.dataDir, p.backups, p.exports, p.logs, p.printSpool]) fs.mkdirSync(d, { recursive: true });
}

export type WindowBounds = { x?: number; y?: number; width: number; height: number; maximized: boolean };

export type DesktopConfig = {
  version: 1;
  installId: string;
  port: number;
  /**
   * AUTH_SECRET for this install: { enc: "dpapi" | "plain", value: base64 }.
   * "dpapi" means "encrypted with Electron safeStorage" (DPAPI on Windows, the
   * Keychain on macOS); the label is kept so existing installs keep loading.
   */
  secret: { enc: "dpapi" | "plain"; value: string };
  lastAutoBackupAt?: string;
  /**
   * Automatic backups: every `intervalHours` (whole hours 1-24, default 4) while the app is open, and a verified copy
   * of each backup in `secondaryDir` (a USB drive, an external disk or a network folder) when one is chosen from the
   * RESTORA menu. Edited by the menu; a value outside the range falls back to the default.
   */
  backup?: { intervalHours?: number; secondaryDir?: string };
  /** Where to look for RESTORA updates (https origin of the RESTORA website); default DEFAULT_UPDATE_ORIGIN. */
  updates?: { origin?: string; snoozedVersion?: string; snoozedUntil?: string };
  window?: WindowBounds;
  printer?: { driver: "mock" | "system"; deviceName?: string };
  /**
   * V6 increment 16 (desktop/main/cloudMode.ts): "local" (default; absent on every earlier install) or "cloud", a thin
   * client of the hosted restaurant at `cloudOrigin` (https). Switching moves or merges nothing.
   */
  mode?: "local" | "cloud";
  cloudOrigin?: string;
  /**
   * Cloud mode only, a printing counter: the print-station token for the hosted site (Option A), encrypted like the
   * install secret ("dpapi") when the OS key store is available. Never sent to the window; used by the print agent only.
   */
  printStation?: { enc: "dpapi" | "plain"; value: string };
};

export type SecretCodec = {
  available: boolean;
  encrypt(plain: string): string;
  decrypt(stored: string): string;
};

export const DEFAULT_PORT = 37_310;

function isPort(n: unknown): n is number {
  return typeof n === "number" && Number.isInteger(n) && n >= 1024 && n <= 65_535;
}

/** Load config.json, creating it (with a fresh per-install secret) on first run. Corrupt files are kept aside, never silently discarded. */
export function loadOrCreateConfig(file: string, codec: SecretCodec, now = new Date()): { config: DesktopConfig; created: boolean } {
  if (fs.existsSync(file)) {
    const raw = fs.readFileSync(file, "utf8");
    try {
      const c = JSON.parse(raw) as DesktopConfig;
      if (c && c.version === 1 && typeof c.installId === "string" && isPort(c.port) && c.secret && typeof c.secret.value === "string") return { config: c, created: false };
    } catch {
      /* fall through */
    }
    fs.renameSync(file, `${file}.corrupt-${now.getTime()}`);
  }
  const secret = randomBytes(48).toString("base64url");
  const config: DesktopConfig = {
    version: 1,
    installId: randomUUID(),
    port: DEFAULT_PORT,
    secret: codec.available ? { enc: "dpapi", value: codec.encrypt(secret) } : { enc: "plain", value: secret },
  };
  saveConfig(file, config);
  return { config, created: true };
}

export function readSecret(config: DesktopConfig, codec: SecretCodec): string {
  if (config.secret.enc === "dpapi") {
    if (!codec.available) throw new Error("This installation's secret is protected by the operating system key store and cannot be read by the current user");
    return codec.decrypt(config.secret.value);
  }
  return config.secret.value;
}

/**
 * The secret, or a fresh one when the stored one cannot be decrypted.
 *
 * Electron's safeStorage key lives in Chromium's "Local State" file, which Chromium writes lazily. A brand-new install
 * killed in its first seconds (crash, power cut) kept a config.json whose secret was encrypted with a key that never
 * reached the disk, or that a second launch replaced with its own; every later start failed to decrypt it and the app
 * could not start at all (desktop:verify 2026-10-25). A secret this machine and user cannot decrypt never becomes
 * readable again (the same holds for a data folder copied to another PC or user), so refusing to start only keeps the
 * restaurant closed. Instead the config is set aside (`.unreadable-<time>`, never deleted, so the old secret can still
 * be put back by hand) and a new secret is issued, keeping the install id, port, window and printer settings. Sessions
 * end (staff sign in again) and any integration key saved under the old secret must be re-entered. The restaurant's
 * data is not touched. When the OS key store itself is unavailable, nothing is reset: the error stands.
 */
export function readOrRecoverSecret(file: string, config: DesktopConfig, codec: SecretCodec, now = new Date()): { secret: string; config: DesktopConfig; recovered: boolean } {
  try {
    return { secret: readSecret(config, codec), config, recovered: false };
  } catch (e) {
    if (config.secret.enc !== "dpapi" || !codec.available) throw e;
  }
  fs.renameSync(file, `${file}.unreadable-${now.getTime()}`);
  const secret = randomBytes(48).toString("base64url");
  const fresh: DesktopConfig = { ...config, secret: { enc: "dpapi", value: codec.encrypt(secret) } };
  saveConfig(file, fresh);
  return { secret, config: fresh, recovered: true };
}

/** Atomic write (temp file + rename) so a crash never leaves a half-written config. */
export function saveConfig(file: string, config: DesktopConfig): void {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(config, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/**
 * File name of Prisma's Node-API query engine for a platform/arch, as `prisma
 * generate` writes it into node_modules/.prisma/client. The packaged server only
 * contains the engine of the machine it was built on (no cross-compilation), so
 * desktop/scripts/after-pack.cjs refuses packages whose engine does not match.
 */
export function prismaEngineFile(platform: NodeJS.Platform, arch: string): string | null {
  if (platform === "win32") return "query_engine-windows.dll.node";
  if (platform === "darwin") return arch === "arm64" ? "libquery_engine-darwin-arm64.dylib.node" : "libquery_engine-darwin.dylib.node";
  return null; // Linux engines depend on the OpenSSL version: let Prisma find its own.
}

/** Encrypt a print-station token for config.json (OS key store when available, as the install secret). */
export function sealPrintStationToken(token: string, codec: SecretCodec): { enc: "dpapi" | "plain"; value: string } {
  return codec.available ? { enc: "dpapi", value: codec.encrypt(token) } : { enc: "plain", value: token };
}

/** The stored print-station token, or null when there is none or it cannot be decrypted by this Windows user. */
export function openPrintStationToken(config: Pick<DesktopConfig, "printStation">, codec: SecretCodec): string | null {
  const s = config.printStation;
  if (!s || typeof s.value !== "string") return null;
  try {
    const t = s.enc === "dpapi" ? (codec.available ? codec.decrypt(s.value) : null) : s.value;
    return t && /^[0-9a-f]{64}$/.test(t) ? t : null;
  } catch {
    return null;
  }
}
