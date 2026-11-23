/**
 * Desktop Cloud Mode policy (V6 increment 16; docs/v6/DESKTOP_CLOUD_ACCEPTANCE.md §2). Pure Node, no Electron imports,
 * unit-tested (tests/desktop/cloud-mode.test.ts).
 *
 * The installed app runs in one of two modes, chosen by the person and stored in config.json:
 *  - "local" (the default, and what every existing install is): a restaurant on this computer, its own SQLite file
 *    and local server, works without internet;
 *  - "cloud": a thin client of a hosted RESTORA restaurant. The window loads the hosted origin over HTTPS and nothing
 *    else: no database, no local server, no preload bridge, no backups or print agent. Nothing is stored here.
 * Switching never moves or merges data. A cloud origin that is not valid is an error shown to the person, never a
 * silent fall-back to local data (that would put orders in the wrong restaurant).
 */

export type DesktopMode = "local" | "cloud";

export type ResolvedMode = { mode: "local" } | { mode: "cloud"; origin: string } | { mode: "misconfigured"; error: string };

/** What the person reads before choosing or switching (docs/cloud-sync-status.md §3). */
export const DATA_OWNERSHIP_TEXT = {
  local: "Local restaurant: everything is stored on this computer and works without internet. Only this computer can use it. Back it up from the RESTORA menu.",
  cloud: "RESTORA cloud restaurant: everything is stored on the RESTORA server and is the same on every signed-in device. This computer needs internet. Nothing is stored here.",
  switching: "Switching does not move or merge anything. A restaurant already on this computer stays here, untouched, and you can switch back to it.",
} as const;

/**
 * A hosted RESTORA address: https only (plain http only for a loopback test server when `allowLoopbackHttp`), no user
 * name or password, no path, query or fragment beyond "/". Returns the origin ("https://host[:port]").
 */
export function validateCloudOrigin(raw: unknown, opts: { allowLoopbackHttp?: boolean } = {}): { ok: true; origin: string } | { ok: false; error: string } {
  if (typeof raw !== "string" || !raw.trim()) return { ok: false, error: "Enter the address of your RESTORA cloud restaurant" };
  const text = raw.trim();
  if (text.length > 200 || /[\u0000-\u001f\s]/.test(text)) return { ok: false, error: "That is not a web address" };
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    return { ok: false, error: "That is not a web address (it must start with https://)" };
  }
  const loopback = u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.hostname === "[::1]";
  if (u.protocol !== "https:" && !(u.protocol === "http:" && loopback && opts.allowLoopbackHttp)) return { ok: false, error: "The address must start with https://" };
  if (u.username || u.password) return { ok: false, error: "The address must not contain a user name or password" };
  if ((u.pathname !== "/" && u.pathname !== "") || u.search || u.hash) return { ok: false, error: "Enter only the address, without a path (for example https://restaurant.example.com)" };
  if (!u.hostname.includes(".") && !loopback) return { ok: false, error: "Enter the full address (for example https://restaurant.example.com)" };
  return { ok: true, origin: u.origin };
}

/** The mode this start runs in. A missing mode is "local" (every install made before Cloud Mode). */
export function resolveDesktopMode(config: { mode?: unknown; cloudOrigin?: unknown }, opts: { allowLoopbackHttp?: boolean } = {}): ResolvedMode {
  if (config.mode === undefined || config.mode === "local") return { mode: "local" };
  if (config.mode !== "cloud") return { mode: "misconfigured", error: `Unknown mode "${String(config.mode).slice(0, 20)}" in config.json` };
  const v = validateCloudOrigin(config.cloudOrigin, opts);
  return v.ok ? { mode: "cloud", origin: v.origin } : { mode: "misconfigured", error: `The RESTORA cloud address in config.json is not valid: ${v.error}` };
}

/**
 * Ask "local or cloud?" before anything is created: whenever no mode has been chosen yet and there is no restaurant
 * database. config.json is written before the question, so a first run closed, killed or crashed on the mode page leaves
 * a config without a mode; the next start asks again instead of silently becoming a local restaurant. An install with a
 * restaurant database (every install made before Cloud Mode has one and no mode: it stays local) is never asked here.
 */
export function needsModeChoice(config: { mode?: unknown }, databaseExists: boolean): boolean {
  return config.mode === undefined && !databaseExists;
}

/**
 * Print station (Option A): a counter PC of a cloud restaurant prints that outlet's bills and kitchen tickets on its own
 * Windows printer with the token the Owner created on the hosted site (shown there once). Optional: a PC that does not
 * print (the owner's laptop) has none.
 */
export const PRINT_STATION_TOKEN = /^[0-9a-f]{64}$/;

export type ModeChoice = { mode: "local" } | { mode: "cloud"; origin: string; printStationToken?: string };

/** The mode page's answer at the IPC boundary: exactly { mode } or { mode: "cloud", cloudOrigin, printStationToken? }. */
export function validateModeChoice(raw: unknown, opts: { allowLoopbackHttp?: boolean } = {}): { ok: true; value: ModeChoice } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "Expected an object" };
  const o = raw as Record<string, unknown>;
  const extra = Object.keys(o).filter((k) => k !== "mode" && k !== "cloudOrigin" && k !== "printStationToken");
  if (extra.length) return { ok: false, error: `Unexpected field: ${extra[0].slice(0, 40)}` };
  const token = typeof o.printStationToken === "string" ? o.printStationToken.trim().toLowerCase() : o.printStationToken;
  if (o.mode === "local") {
    if (token !== undefined && token !== "") return { ok: false, error: "A local restaurant prints by itself; it takes no print station token" };
    return o.cloudOrigin === undefined ? { ok: true, value: { mode: "local" } } : { ok: false, error: "A local restaurant has no cloud address" };
  }
  if (o.mode !== "cloud") return { ok: false, error: "Choose local or cloud" };
  if (token !== undefined && token !== "" && (typeof token !== "string" || !PRINT_STATION_TOKEN.test(token))) {
    return { ok: false, error: "A print station token is 64 characters (0-9 and a-f), exactly as shown when the Owner created it" };
  }
  const v = validateCloudOrigin(o.cloudOrigin, opts);
  if (!v.ok) return { ok: false, error: v.error };
  return { ok: true, value: token ? { mode: "cloud", origin: v.origin, printStationToken: token as string } : { mode: "cloud", origin: v.origin } };
}

/**
 * What happens to this PC's stored print-station token after a mode choice:
 *  - a new token was given: "set";
 *  - local mode, or a different cloud address (the token belongs to the other site): "clear";
 *  - otherwise "keep" (re-confirming the same address does not lose the token).
 */
export function nextPrintStation(previousOrigin: string | undefined, choice: ModeChoice): "set" | "clear" | "keep" {
  if (choice.mode === "local") return "clear";
  if (choice.printStationToken) return "set";
  return previousOrigin === choice.origin ? "keep" : "clear";
}

/** The first page a cloud-mode window opens. */
export const cloudStartUrl = (origin: string) => `${origin}/login`;

/** Seconds between automatic reconnection attempts while the cloud cannot be reached (doubling, capped). */
export function reconnectDelayMs(attempt: number): number {
  return Math.min(60_000, 5_000 * 2 ** Math.max(0, Math.min(attempt, 4)));
}
