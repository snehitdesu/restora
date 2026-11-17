/**
 * Verifies the PACKAGED desktop app — Windows: dist-desktop/win-unpacked/Aharos.exe,
 * macOS: dist-desktop/mac{,-arm64}/RESTORA.app — which Playwright cannot drive
 * once its fuses are flipped (it needs --inspect):
 *
 *  1. fuses   — the security fuses in electron-builder.yml are set in the exe;
 *              macOS: the bundle's code signature is still valid after the fuses
 *              were flipped (Apple Silicon kills a binary whose pages no longer
 *              match its signature);
 *  2. upgrade — a restaurant database from the previous release (ad547ae, 9
 *               migrations, real rows) is upgraded by the real binary on start:
 *               verified pre-migration backup, data intact, Owner signs in over
 *               the real API, automatic backup verified; session cookie HttpOnly + SameSite=Lax;
 *               a foreign Host (DNS rebinding) gets 421 on a page and on the sign-in API (AUTH-05);
 *  3. attacks — ELECTRON_RUN_AS_NODE, NODE_OPTIONS, --inspect and
 *               --remote-debugging-port cannot run code / attach a debugger;
 *  4. asar    — a tampered app.asar refuses to load (embedded integrity);
 *  5. lifecycle — a second launch on the same data exits while the first keeps serving; a hard kill while signed
 *               in loses nothing (restart serves, integrity ok, rows unchanged);
 *  6. day     — orders, KOT lifecycle, split/partial payments, over-payment refusal, kitchen void removed by a
 *               manager (re-auth) and written off as waste, refund; stock ledger checked to the gram.
 *
 *   npm run desktop:pack && npm run desktop:verify     (on Windows or macOS, for that OS's package)
 */
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import bcrypt from "bcryptjs";
import { PrismaClient } from "@prisma/client";
import { getCurrentFuseWire, FuseV1Options } from "@electron/fuses";
import { applyMigrations, inspectMigrations, loadMigrations } from "../runtime/migrator";
import { sqliteUrl } from "../runtime/backup";
import { loadOrCreateConfig, saveConfig, type DesktopConfig, type SecretCodec } from "../main/config";

// @electron/fuses (via electron-builder) does not export its FuseState enum: a fuse byte is ASCII '0' / '1'.
enum FuseState {
  DISABLE = 48,
  ENABLE = 49,
}

const root = process.cwd();
const isMac = process.platform === "darwin";
const isWin = process.platform === "win32";
/**
 * The unpacked package directory (copied whole for the tamper test) and the binary to launch inside it.
 * AHAROS_PACKAGE_DIR verifies a package built into another output folder (a new candidate built next to an
 * earlier one, whose dist-desktop/win-unpacked must stay as it was released).
 */
const unpacked = process.env.AHAROS_PACKAGE_DIR ? path.resolve(process.env.AHAROS_PACKAGE_DIR) : isMac ? path.join(root, "dist-desktop", process.arch === "arm64" ? "mac-arm64" : "mac", "RESTORA.app") : path.join(root, "dist-desktop", "win-unpacked");
const binaryIn = (pkg: string) => (isMac ? path.join(pkg, "Contents", "MacOS", "RESTORA") : path.join(pkg, "Aharos.exe"));
const asarIn = (pkg: string) => (isMac ? path.join(pkg, "Contents", "Resources", "app.asar") : path.join(pkg, "resources", "app.asar"));
const EXE = binaryIn(unpacked);
const MIGRATIONS = loadMigrations(path.join(root, "prisma", "migrations"));
const PREVIOUS_RELEASE = MIGRATIONS.filter((m) => m.name <= "20261004090000_export_lifecycle");
const OWNER = { email: "owner@upgrade.example", password: "Upgrade-Test-Passw0rd!" };
const work = fs.mkdtempSync(path.join(os.tmpdir(), "aharos-verify-"));
const results: { check: string; ok: boolean; detail?: string }[] = [];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function check(name: string, ok: boolean, detail?: string) {
  results.push({ check: name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}

/** Env for launching the app: never inherit a developer's Electron/Node switches. */
function appEnv(dataDir: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, AHAROS_DATA_DIR: dataDir, ...extra };
  for (const k of ["ELECTRON_RUN_AS_NODE", "NODE_OPTIONS", "DATABASE_URL"]) if (!(k in extra)) delete env[k];
  return env;
}
/** Main-process stderr per launch (Electron reports pages it could not load there). */
const stderrOf = new WeakMap<ChildProcess, string[]>();
function launch(dataDir: string, args: string[] = [], extra: Record<string, string> = {}): ChildProcess {
  // POSIX: own process group, so killTree() also ends the Electron helpers and utility processes.
  const p = spawn(EXE, args, { env: appEnv(dataDir, extra), stdio: ["ignore", "ignore", "pipe"], windowsHide: true, detached: !isWin });
  const lines: string[] = [];
  stderrOf.set(p, lines);
  p.stderr?.on("data", (d) => lines.push(String(d)));
  return p;
}
/** No page (splash, setup wizard, app window) failed to load. */
function pagesLoaded(p: ChildProcess, dataDir: string): { ok: boolean; detail: string } {
  const bad = [...(stderrOf.get(p) ?? []), readLog(dataDir)].join("\n").match(/(Failed to load URL|Page failed to load)[^\n]*/);
  return { ok: !bad, detail: bad ? bad[0].slice(0, 200) : "splash + windows loaded" };
}
function killTree(p: ChildProcess) {
  if (p.pid && p.exitCode === null) {
    try {
      if (isWin) execFileSync("taskkill", ["/PID", String(p.pid), "/T", "/F"], { stdio: "ignore" });
      else process.kill(-p.pid, "SIGKILL");
    } catch {
      /* already gone */
    }
  }
}
function exitWithin(p: ChildProcess, ms: number): Promise<number | null> {
  return new Promise((resolve) => {
    if (p.exitCode !== null) return resolve(p.exitCode);
    const t = setTimeout(() => resolve(null), ms);
    p.once("exit", (code) => {
      clearTimeout(t);
      resolve(code);
    });
  });
}
/** One HTTP request to the loopback server with headers fetch() will not send (Host); resolves to the status code. */
function rawRequest(port: number, method: string, urlPath: string, headers: Record<string, string>, body?: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path: urlPath, headers: body === undefined ? headers : { ...headers, "content-length": String(Buffer.byteLength(body)) } }, (res) => {
      res.resume();
      res.on("end", () => resolve(res.statusCode ?? 0));
    });
    req.on("error", reject);
    req.setTimeout(30_000, () => req.destroy(new Error(`${method} ${urlPath} timed out`)));
    req.end(body);
  });
}

function listening(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.connect({ port, host: "127.0.0.1" });
    s.once("connect", () => (s.destroy(), resolve(true)));
    s.once("error", () => resolve(false));
  });
}
async function waitFor<T>(what: string, fn: () => Promise<T | undefined> | T | undefined, ms: number): Promise<T> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const v = await fn();
    if (v !== undefined && v !== null && v !== false) return v as T;
    await sleep(250);
  }
  throw new Error(`Timed out waiting for ${what}`);
}
const readLog = (dataDir: string) => {
  const f = path.join(dataDir, "logs", "main.log");
  return fs.existsSync(f) ? fs.readFileSync(f, "utf8") : "";
};
const open = (file: string) => new PrismaClient({ datasources: { db: { url: `${sqliteUrl(file)}?connection_limit=1` } }, log: ["error"] });

// ---------------- 1. fuses ----------------
async function verifyFuses() {
  const wire = await getCurrentFuseWire(isMac ? unpacked : EXE); // macOS: the .app (fuses live in the Electron Framework)
  const want: [string, FuseV1Options, FuseState][] = [
    ["RunAsNode", FuseV1Options.RunAsNode, FuseState.DISABLE],
    ["EnableNodeOptionsEnvironmentVariable", FuseV1Options.EnableNodeOptionsEnvironmentVariable, FuseState.DISABLE],
    ["EnableNodeCliInspectArguments", FuseV1Options.EnableNodeCliInspectArguments, FuseState.DISABLE],
    ["EnableCookieEncryption", FuseV1Options.EnableCookieEncryption, FuseState.ENABLE],
    ["OnlyLoadAppFromAsar", FuseV1Options.OnlyLoadAppFromAsar, FuseState.ENABLE],
    ["EnableEmbeddedAsarIntegrityValidation", FuseV1Options.EnableEmbeddedAsarIntegrityValidation, FuseState.ENABLE],
  ];
  for (const [name, opt, state] of want) check(`fuse ${name}`, (wire as unknown as Record<number, number>)[opt] === state, `expected ${state === FuseState.ENABLE ? "enabled" : "disabled"}`);
  if (isMac) {
    let detail = "valid on disk, satisfies its Designated Requirement";
    let ok = true;
    try {
      execFileSync("codesign", ["--verify", "--deep", "--strict", "--verbose=2", unpacked], { stdio: "pipe" });
    } catch (e) {
      ok = false;
      detail = String((e as { stderr?: Buffer }).stderr ?? e).trim().split("\n").slice(-3).join(" | ").slice(0, 300);
    }
    check("macOS code signature is valid after the fuses were flipped (codesign --verify --deep --strict)", ok, detail);
  }
}

// ---------------- 2. upgrade a previous-release restaurant ----------------
async function previousReleaseDataDir(): Promise<string> {
  const dataDir = path.join(work, "upgrade");
  const dbFile = path.join(dataDir, "data", "aharos.db");
  fs.mkdirSync(path.dirname(dbFile), { recursive: true });
  const db = open(dbFile);
  try {
    await applyMigrations(db, PREVIOUS_RELEASE);
    await db.$queryRawUnsafe("PRAGMA journal_mode = WAL");
    const now = "2026-10-01 10:00:00";
    const hash = bcrypt.hashSync(OWNER.password, 10);
    for (const s of [
      `INSERT INTO "Organization" (id, name, updatedAt) VALUES ('org1', 'Upgrade Bistro', '${now}')`,
      `INSERT INTO "Outlet" (id, organizationId, code, name, updatedAt) VALUES ('out1', 'org1', 'UPG01', 'Main', '${now}')`,
      `INSERT INTO "User" (id, organizationId, email, name, passwordHash, updatedAt) VALUES ('usr1', 'org1', '${OWNER.email}', 'Owner', '${hash}', '${now}')`,
      `INSERT INTO "Membership" (id, organizationId, userId, role, updatedAt) VALUES ('mem1', 'org1', 'usr1', 'OWNER', '${now}')`,
      `INSERT INTO "Order" (id, organizationId, outletId, status, subtotal, tax, total, updatedAt) VALUES ('ord1', 'org1', 'out1', 'PAID', 1000, 50, 1050, '${now}')`,
      `INSERT INTO "Payment" (id, organizationId, outletId, orderId, method, status, amount, provider, providerRef) VALUES ('pay1', 'org1', 'out1', 'ord1', 'CASH', 'SUCCESS', 1050, 'cash', 'r1')`,
    ])
      await db.$executeRawUnsafe(s);
  } finally {
    await db.$disconnect();
  }
  return dataDir;
}

async function verifyUpgrade() {
  const dataDir = await previousReleaseDataDir();
  const app = launch(dataDir);
  try {
    const port = await waitFor("config.json", () => {
      const f = path.join(dataDir, "config.json");
      return fs.existsSync(f) ? (JSON.parse(fs.readFileSync(f, "utf8")) as { port: number; secret: { enc: string } }) : undefined;
    }, 60_000);
    check(`install secret is protected by the OS key store (${isMac ? "Keychain" : "DPAPI"})`, port.secret.enc === "dpapi", `enc=${port.secret.enc}`);
    const origin = `http://localhost:${port.port}`;
    await waitFor("server health", async () => (await fetch(`http://127.0.0.1:${port.port}/api/health`).catch(() => null))?.ok || undefined, 120_000);
    check("packaged app starts and serves on loopback", true, origin);

    const log = readLog(dataDir);
    check("start-up applied this version's migrations", /Applied migrations: /.test(log), (log.match(/Applied migrations: [^\n]*/) ?? ["none"])[0].slice(0, 160));
    const backups = path.join(dataDir, "backups");
    const pre = fs.readdirSync(backups).find((f) => /-pre-migration\.json$/.test(f));
    const manifest = pre ? (JSON.parse(fs.readFileSync(path.join(backups, pre), "utf8")) as { migrations: string[]; integrity: string }) : null;
    check("verified pre-migration backup holds the previous release", !!manifest && manifest.integrity === "ok" && manifest.migrations.length === PREVIOUS_RELEASE.length);

    const login = await fetch(`${origin}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify(OWNER) });
    const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
    check("previous-release Owner signs in after the upgrade", login.status === 200 && cookie.includes("="), `HTTP ${login.status}`);
    const me = await fetch(`${origin}/api/auth/me`, { headers: { cookie } });
    const body = (await me.json().catch(() => null)) as { data?: { user?: { email?: string }; access?: { roles?: string[] } } } | null;
    check("session works against the upgraded data", me.status === 200 && body?.data?.user?.email === OWNER.email && !!body?.data?.access?.roles?.includes("OWNER"));

    // W10: the session cookie the packaged server sets (attributes as the server sent them, not a test double).
    const sessionCookie = (login.headers.getSetCookie?.() ?? [login.headers.get("set-cookie") ?? ""]).find((c) => c.startsWith("aharos_session=")) ?? "";
    check("packaged app: session cookie is HttpOnly and SameSite=Lax", /;\s*HttpOnly/i.test(sessionCookie) && /;\s*SameSite=Lax/i.test(sessionCookie), sessionCookie.replace(/^aharos_session=[^;]*/, "aharos_session=<redacted>"));

    // W8 / AUTH-05 (D3): DNS rebinding. A page on attacker.example resolving to 127.0.0.1 reaches this port with its own
    // Host header; the packaged server must refuse it (421) on pages AND on the sign-in API, and serve the loopback names.
    const foreignHost = `attacker.example:${port.port}`;
    const rebindPage = await rawRequest(port.port, "GET", "/login", { host: foreignHost });
    const rebindLogin = await rawRequest(port.port, "POST", "/api/auth/login", { host: foreignHost, origin: `http://${foreignHost}`, "content-type": "application/json" }, JSON.stringify(OWNER));
    const loopbackPage = await rawRequest(port.port, "GET", "/login", { host: `localhost:${port.port}` });
    check("packaged app: foreign Host is refused with 421 (page and sign-in API); localhost is served", rebindPage === 421 && rebindLogin === 421 && loopbackPage !== 421 && loopbackPage < 400, `page=${rebindPage} login=${rebindLogin} localhost=${loopbackPage}`);

    const auto = await waitFor("automatic backup", () => fs.readdirSync(backups).find((f) => /-auto\.json$/.test(f)), 90_000).catch(() => undefined);
    check("automatic verified backup after start-up", !!auto);
    check("no renderer request was blocked in normal operation", !/Blocked (renderer request|navigation)/.test(readLog(dataDir)));
    const pages = pagesLoaded(app, dataDir);
    check("splash and app window pages load from the fused app.asar", pages.ok, pages.detail);
  } finally {
    killTree(app);
    await exitWithin(app, 10_000);
  }
  // The data on disk after the upgrade (app stopped).
  const db = open(path.join(dataDir, "data", "aharos.db"));
  try {
    const status = await inspectMigrations(db, MIGRATIONS);
    check("database is fully migrated with no problems", status.pending.length === 0 && status.problems.length === 0, `pending=${status.pending.length}`);
    const rows = await db.$queryRawUnsafe<{ n: string }[]>(`SELECT (SELECT name FROM "Organization") || '|' || (SELECT CAST(total AS TEXT) FROM "Order") || '|' || (SELECT CAST(amount AS TEXT) FROM "Payment") AS n`);
    check("restaurant rows survived the upgrade unchanged", rows[0]?.n === "Upgrade Bistro|1050|1050", rows[0]?.n);
  } finally {
    await db.$disconnect();
  }
}

// ---------------- 2b. first run: setup wizard ----------------
/**
 * A brand-new install first shows the Local/Cloud mode page (mode.html), which this script cannot click: the packaged
 * exe's debugging fuses are off. That page is driven for real by desktop/e2e/desktop.spec.ts. Here the choice it would
 * write ({ mode: "local" } in config.json) is written beforehand, through the app's own config module, into a disposable
 * data folder; the real binary then skips the mode page and must migrate an empty database and open the setup wizard.
 */
async function verifyFirstRun() {
  const dataDir = path.join(work, "first-run");
  fs.mkdirSync(dataDir, { recursive: true });
  const configFile = path.join(dataDir, "config.json");
  // Test only: no OS key store, so the disposable secret is stored as { enc: "plain" } (the app reads it as such).
  const plaintextCodec: SecretCodec = {
    available: false,
    encrypt: () => {
      throw new Error("test codec: no encryption");
    },
    decrypt: () => {
      throw new Error("test codec: no decryption");
    },
  };
  const { config } = loadOrCreateConfig(configFile, plaintextCodec);
  saveConfig(configFile, { ...config, mode: "local" });
  const app = launch(dataDir);
  try {
    await waitFor("database ready", () => /Database ready \(journal=wal, initialized=false\)/.test(readLog(dataDir)) || undefined, 90_000);
    // Positive signal (desktop/main/main.ts, setup:defaults): setup.html loaded from app.asar, setup.js ran, and the
    // main process accepted the page as the setup window's sender. Same 8 s budget the fixed wait used to have.
    const wizard = await waitFor("setup wizard loaded", () => /Setup wizard loaded \(setup\.html, bridge ready\)/.test(readLog(dataDir)) || undefined, 8_000).catch(() => false);
    const pages = pagesLoaded(app, dataDir);
    const kept = JSON.parse(fs.readFileSync(configFile, "utf8")) as { installId?: string; mode?: string };
    const configAccepted = kept.installId === config.installId && kept.mode === "local" && !fs.readdirSync(dataDir).some((f) => f.startsWith("config.json.corrupt-") || f.startsWith("config.json.unreadable-"));
    check("first run (local mode chosen): empty database migrated, setup wizard page loads", wizard === true && pages.ok && configAccepted && app.exitCode === null, `setup wizard loaded=${wizard === true}; ${pages.detail}; prepared local-mode config kept=${configAccepted}`);
  } finally {
    killTree(app);
    await exitWithin(app, 10_000);
  }
}

// ---------------- 2c. first run killed before the OS key store was saved ----------------
/** A brand-new install killed the moment its config.json appears (power cut): the next start must still start. */
async function verifyEarlyCrash() {
  const dataDir = path.join(work, "early-crash");
  const app = launch(dataDir);
  try {
    await waitFor("config.json", () => fs.existsSync(path.join(dataDir, "config.json")) || undefined, 60_000);
  } finally {
    killTree(app);
    await exitWithin(app, 10_000);
  }
  // The first launch was killed on the Local/Cloud page, so its config.json has no mode and the next start would ask
  // again (desktop/main/cloudMode.ts needsModeChoice), which this script cannot click. Record the choice the page would
  // write, keeping everything the killed launch wrote, above all its secret: that secret is what this check is about.
  const configFile = path.join(dataDir, "config.json");
  const written = JSON.parse(fs.readFileSync(configFile, "utf8")) as DesktopConfig;
  saveConfig(configFile, { ...written, mode: "local" });
  const prepared = JSON.parse(fs.readFileSync(configFile, "utf8")) as DesktopConfig;
  if (prepared.secret.enc !== written.secret.enc || prepared.secret.value !== written.secret.value || prepared.installId !== written.installId) throw new Error("early-crash: preparing the local-mode config changed the first launch's secret");
  // Windows keeps Electron's safeStorage key in "Local State", written lazily, so a power cut can lose it (the app must
  // then re-issue the secret). macOS keeps it in the Keychain, written before anything is encrypted, so there the
  // secret must simply survive.
  const keychain = process.platform === "darwin";
  const keyStoreSaved = !keychain && fs.existsSync(path.join(dataDir, "Local State"));
  const again = launch(dataDir);
  try {
    const started = await waitFor("database ready or a start-up error", () => (/Database ready/.test(readLog(dataDir)) ? "ready" : /could not start/.test(readLog(dataDir)) ? "error" : undefined), 90_000).catch(() => "timeout");
    const set = fs.readdirSync(dataDir).some((f) => f.startsWith("config.json.unreadable-"));
    const keyStoreOk = keychain ? !set : keyStoreSaved || set;
    const how = keychain ? `key store is the macOS Keychain; secret kept=${!set}` : keyStoreSaved ? "key store was saved in time (race not hit this run)" : `key store lost; secret re-issued=${set}`;
    check("first run killed before the OS key store was saved: the next start still starts", started === "ready" && again.exitCode === null && keyStoreOk, `${how}; start=${started}`);
  } finally {
    killTree(again);
    await exitWithin(again, 10_000);
  }
}

// ---------------- 3. launch attacks ----------------
async function verifyAttacks() {
  const marker = path.join(work, "pwned.txt");
  const payload = path.join(work, "payload.js");
  fs.writeFileSync(payload, `require("fs").writeFileSync(${JSON.stringify(marker)}, "x");`);

  const runAsNode = launch(path.join(work, "a1"), ["-e", `require("fs").writeFileSync(${JSON.stringify(marker)}, "x")`], { ELECTRON_RUN_AS_NODE: "1" });
  await sleep(8_000);
  killTree(runAsNode);
  check("ELECTRON_RUN_AS_NODE cannot run code as the app", !fs.existsSync(marker));

  const nodeOptions = launch(path.join(work, "a2"), [], { NODE_OPTIONS: `--require ${JSON.stringify(payload)}` });
  await sleep(8_000);
  killTree(nodeOptions);
  check("NODE_OPTIONS --require is ignored", !fs.existsSync(marker));

  for (const [label, arg, port] of [["--inspect", "--inspect=39229", 39229], ["--remote-debugging-port", "--remote-debugging-port=39222", 39222]] as const) {
    const p = launch(path.join(work, `a-${port}`), [arg]);
    let opened = false;
    const deadline = Date.now() + 8_000;
    while (Date.now() < deadline && p.exitCode === null) {
      if (await listening(port)) opened = true;
      await sleep(100);
    }
    const code = await exitWithin(p, 10_000);
    killTree(p);
    check(`${label}: packaged app refuses to start and no debugger is reachable`, code === 1 && !opened && !(await listening(port)), `exit=${code}, portOpened=${opened}`);
  }
}

// ---------------- 5. lifecycle: second launch, hard crash, restart ----------------
/** The upgraded restaurant from verifyUpgrade (app stopped): one instance at a time, and a crash loses nothing. */
async function verifyLifecycle() {
  const dataDir = path.join(work, "upgrade");
  const portOf = () => (JSON.parse(fs.readFileSync(path.join(dataDir, "config.json"), "utf8")) as { port: number }).port;
  const healthy = async () => (await fetch(`http://127.0.0.1:${portOf()}/api/health`).catch(() => null))?.ok || undefined;
  const signIn = async () => {
    const origin = `http://localhost:${portOf()}`;
    return (await fetch(`${origin}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify(OWNER) })).status;
  };

  const first = launch(dataDir);
  try {
    await waitFor("server health", healthy, 120_000);
    const second = launch(dataDir);
    const code = await exitWithin(second, 30_000);
    killTree(second);
    check("a second launch on the same data folder exits; the running instance keeps serving", code !== null && first.exitCode === null && !!(await healthy()), `second exit=${code}`);

    // A crash while in use: a sign-in has just written its session row, then the process tree is killed outright.
    const status = await signIn();
    killTree(first);
    await exitWithin(first, 10_000);
    // POSIX: a process killed by a signal exits with exitCode null and signalCode "SIGKILL"; Windows (taskkill /F): exit code 1.
    check("hard kill while signed in (simulated crash)", status === 200 && (first.exitCode !== null || first.signalCode !== null), `sign-in HTTP ${status}; ended by ${first.signalCode ?? `exit ${first.exitCode}`}`);
  } finally {
    killTree(first);
    await exitWithin(first, 10_000);
  }

  const restarted = launch(dataDir);
  try {
    await waitFor("server health after the crash", healthy, 120_000);
    check("restart after the crash serves again and the Owner signs in", (await signIn()) === 200);
  } finally {
    killTree(restarted);
    await exitWithin(restarted, 10_000);
  }
  const db = open(path.join(dataDir, "data", "aharos.db"));
  try {
    const integrity = await db.$queryRawUnsafe<{ integrity_check: string }[]>("PRAGMA integrity_check");
    const rows = await db.$queryRawUnsafe<{ n: string }[]>(`SELECT (SELECT name FROM "Organization") || '|' || (SELECT CAST(total AS TEXT) FROM "Order") || '|' || (SELECT CAST(amount AS TEXT) FROM "Payment") AS n`);
    check("after crash and restart: database integrity ok, restaurant rows unchanged", integrity[0]?.integrity_check === "ok" && rows[0]?.n === "Upgrade Bistro|1050|1050", `${integrity[0]?.integrity_check} ${rows[0]?.n}`);
  } finally {
    await db.$disconnect();
  }
}

// ---------------- 6. a restaurant day on the packaged binary ----------------
/**
 * Seeds a fresh database (all migrations, one outlet, four roles, a dish with an approved recipe), then runs the money
 * and stock flows through the packaged app's real API with real sessions: an idempotent order with its KOT, the kitchen
 * lifecycle, split + partial payments with an over-payment refused, a kitchen void taken off the bill by a manager
 * (password re-confirmed) and written off as waste, a refund. Then reads the stock ledger back to the gram.
 */
async function verifyRestaurantDay() {
  const dataDir = path.join(work, "day");
  const dbFile = path.join(dataDir, "data", "aharos.db");
  fs.mkdirSync(path.dirname(dbFile), { recursive: true });
  const PASSWORD = "Day-Test-Passw0rd!";
  const ids = { org: "dayorg", outlet: "dayout", rice: "dayrice", bowl: "daybowl", chai: "daychai", manager: "daymgr" };
  const seed = open(dbFile);
  try {
    await applyMigrations(seed, MIGRATIONS);
    await seed.$queryRawUnsafe("PRAGMA journal_mode = WAL");
    const hash = bcrypt.hashSync(PASSWORD, 10);
    await seed.organization.create({ data: { id: ids.org, name: "Day Cafe", timezone: "Asia/Kolkata" } });
    await seed.outlet.create({ data: { id: ids.outlet, organizationId: ids.org, code: "DAY01", name: "Day Cafe", timezone: "Asia/Kolkata" } });
    for (const [id, role, outletId] of [["dayowner", "OWNER", null], [ids.manager, "MANAGER", ids.outlet], ["daycash", "CASHIER", ids.outlet], ["daychef", "KITCHEN", ids.outlet]] as const) {
      await seed.user.create({ data: { id, organizationId: ids.org, email: `${id}@day.example`, name: id, passwordHash: hash } });
      await seed.membership.create({ data: { organizationId: ids.org, userId: id, role, outletId } });
    }
    const kg = await seed.unit.create({ data: { organizationId: ids.org, code: "kg", name: "kg", kind: "WEIGHT" } });
    const g = await seed.unit.create({ data: { organizationId: ids.org, code: "g", name: "g", kind: "WEIGHT" } });
    await seed.unitConversion.create({ data: { organizationId: ids.org, fromUnitId: g.id, toUnitId: kg.id, factor: 0.001 } });
    await seed.material.create({ data: { id: ids.rice, organizationId: ids.org, sku: "RICE", name: "Rice", baseUnitId: kg.id } });
    await seed.menuItem.create({ data: { id: ids.bowl, organizationId: ids.org, name: "Rice Bowl", price: 200, taxPct: 5 } });
    await seed.menuItem.create({ data: { id: ids.chai, organizationId: ids.org, name: "Chai", price: 40, taxPct: 5 } });
    const recipe = await seed.recipe.create({ data: { organizationId: ids.org, name: "Rice Bowl", outputType: "MENU_ITEM", menuItemId: ids.bowl } });
    const version = await seed.recipeVersion.create({ data: { organizationId: ids.org, recipeId: recipe.id, version: 1, status: "APPROVED", yieldQty: 1 } });
    await seed.recipeLine.create({ data: { organizationId: ids.org, recipeVersionId: version.id, componentType: "MATERIAL", materialId: ids.rice, qty: 200, unitId: g.id } });
  } finally {
    await seed.$disconnect();
  }

  type Res = { status: number; body: { ok?: boolean; data?: Record<string, unknown> & Array<Record<string, unknown>>; error?: { code?: string; message?: string } } };
  let origin = "";
  /** Server-side latency per call kind (ms), reported after the day (measurements, not pass/fail checks). */
  const timings = new Map<string, number[]>();
  const api = async (cookie: string, method: string, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<Res> => {
    const t0 = performance.now();
    const r = await fetch(`${origin}${url}`, { method, headers: { cookie, origin, ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers }, body: body !== undefined ? JSON.stringify(body) : undefined });
    const res = { status: r.status, body: (await r.json().catch(() => ({}))) as Res["body"] };
    const kind = `${method} ${url.replace(/\?.*$/, "").replace(/\/[a-z0-9]{20,}(?=\/|$)/gi, "/:id")}`;
    timings.set(kind, [...(timings.get(kind) ?? []), performance.now() - t0]);
    return res;
  };
  const signIn = async (id: string) => {
    const r = await fetch(`${origin}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify({ email: `${id}@day.example`, password: PASSWORD }) });
    return (r.headers.get("set-cookie") ?? "").split(";")[0];
  };

  const app = launch(dataDir);
  let order1 = "", order2 = "", cashPayment = "";
  try {
    const cfg = await waitFor("config.json", () => (fs.existsSync(path.join(dataDir, "config.json")) ? (JSON.parse(fs.readFileSync(path.join(dataDir, "config.json"), "utf8")) as { port: number }) : undefined), 60_000);
    origin = `http://localhost:${cfg.port}`;
    await waitFor("server health", async () => (await fetch(`http://127.0.0.1:${cfg.port}/api/health`).catch(() => null))?.ok || undefined, 120_000);
    const [owner, manager, cashier, chef] = [await signIn("dayowner"), await signIn(ids.manager), await signIn("daycash"), await signIn("daychef")];
    check("day: owner, manager, cashier and kitchen sign in on the packaged app", [owner, manager, cashier, chef].every((c) => c.includes("=")));

    const opening = await api(owner, "POST", "/api/inventory/opening-stock", { outletId: ids.outlet, lines: [{ materialId: ids.rice, qty: 10, rate: 80 }] });
    check("day: opening stock recorded (10 kg rice)", opening.status === 200, `HTTP ${opening.status}`);

    // Order 1: takeaway, 2 bowls + 1 chai, straight to the kitchen; the same request retried (lost response) is the same order.
    const place = { outletId: ids.outlet, channel: "TAKEAWAY", submit: true, items: [{ menuItemId: ids.bowl, qty: 2 }, { menuItemId: ids.chai, qty: 1 }] };
    const first = await api(cashier, "POST", "/api/orders", place, { "idempotency-key": "day-order-1-key-0001" });
    const retry = await api(cashier, "POST", "/api/orders", place, { "idempotency-key": "day-order-1-key-0001" });
    order1 = String(first.body.data?.id ?? "");
    check("day: order placed and sent; a retried request returns the same order", first.status === 200 && retry.body.data?.id === order1 && Number(first.body.data?.total) === 462, `total=${first.body.data?.total}`);

    const kots = await api(chef, "GET", `/api/kitchen/kots?outletId=${ids.outlet}`);
    const kot1 = (kots.body.data ?? []).filter((k) => k.orderId === order1);
    let moved = kot1.length === 1;
    for (const s of ["ACCEPTED", "PREPARING", "READY", "SERVED"]) moved = moved && (await api(chef, "POST", `/api/kitchen/kots/${kot1[0]?.id}/status`, { status: s })).status === 200;
    check("day: exactly one KOT, moved NEW → ACCEPTED → PREPARING → READY → SERVED by the kitchen", moved, `kots=${kot1.length}`);
    check("day: the kitchen cannot take payment", (await api(chef, "POST", "/api/payments", { orderId: order1, method: "CASH", amount: 1 })).status === 403);

    const cash = await api(cashier, "POST", "/api/payments", { orderId: order1, method: "CASH", amount: 200 });
    cashPayment = String(cash.body.data?.id ?? "");
    await api(cashier, "POST", `/api/payments/${cashPayment}/verify`, {});
    const over = await api(cashier, "POST", "/api/payments", { orderId: order1, method: "UPI", amount: 300 });
    const card = await api(cashier, "POST", "/api/payments", { orderId: order1, method: "CARD", amount: 262 });
    const settled = await api(cashier, "POST", `/api/payments/${card.body.data?.id}/verify`, {});
    check("day: split payment cash 200 + card 262 settles; UPI 300 over the 262 balance is refused", over.status === 422 && settled.body.data?.orderSettled === true, `over=${over.status}`);

    // Order 2: the kitchen voids it; only a manager, with a fresh password, takes the bowl off the bill (food was made).
    const two = await api(cashier, "POST", "/api/orders", { outletId: ids.outlet, channel: "TAKEAWAY", submit: true, items: [{ menuItemId: ids.bowl, qty: 1 }, { menuItemId: ids.chai, qty: 1 }] }, { "idempotency-key": "day-order-2-key-0001" });
    order2 = String(two.body.data?.id ?? "");
    const kot2 = ((await api(chef, "GET", `/api/kitchen/kots?outletId=${ids.outlet}`)).body.data ?? []).find((k) => k.orderId === order2);
    await api(chef, "POST", `/api/kitchen/kots/${kot2?.id}/status`, { status: "CANCELLED" });
    const bowlLine = ((two.body.data?.items ?? []) as Array<{ id: string; menuItemId: string }>).find((i) => i.menuItemId === ids.bowl);
    const byCashier = await api(cashier, "POST", `/api/orders/items/${bowlLine?.id}/remove-voided`, { reason: "dropped", wasted: true });
    const noReauth = await api(manager, "POST", `/api/orders/items/${bowlLine?.id}/remove-voided`, { reason: "dropped", wasted: true });
    const reauth = await api(manager, "POST", "/api/auth/reauth", { password: PASSWORD, scope: "order.void_item" });
    const removed = await api(manager, "POST", `/api/orders/items/${bowlLine?.id}/remove-voided`, { reason: "dropped", wasted: true });
    const total2 = Number((await api(cashier, "GET", `/api/orders/${order2}`)).body.data?.total);
    check("day: kitchen void stays on the bill until a manager re-confirms and removes it (cashier 403, no re-auth 403)", byCashier.status === 403 && noReauth.body.error?.code === "ReauthRequiredError" && reauth.status === 200 && removed.status === 200 && total2 === 42, `total=${total2}`);
    const pay2 = await api(cashier, "POST", "/api/payments", { orderId: order2, method: "CASH", amount: 42 });
    check("day: the corrected bill (chai only) settles", (await api(cashier, "POST", `/api/payments/${pay2.body.data?.id}/verify`, {})).body.data?.orderSettled === true);

    // A partial refund needs the manager's fresh password; it gives no stock back.
    await api(manager, "POST", "/api/auth/reauth", { password: PASSWORD, scope: "payment.refund" });
    const refund = await api(manager, "POST", `/api/payments/${cashPayment}/refund`, { amount: 50, reason: "cold chai" });
    check("day: partial refund of 50 by the manager (re-confirmed)", refund.status === 200, `HTTP ${refund.status}`);
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
    check("day: money desk for the day answers", (await api(manager, "GET", `/api/finance/money-desk?outletId=${ids.outlet}&businessDate=${day}`)).status === 200);

    for (const [kind, ms] of timings) console.log(`INFO  latency ${kind}: ${ms.map((m) => Math.round(m)).join(", ")} ms`);
    if (isWin && app.pid) {
      // Working set of the app's whole process tree (Electron main, renderers, GPU, the server child), after the day.
      const ps = `$all = Get-CimInstance Win32_Process; $ids = @(${app.pid}); do { $n = $ids.Count; $ids = @($ids + ($all | Where-Object { $ids -contains $_.ParentProcessId } | ForEach-Object { $_.ProcessId }) | Select-Object -Unique) } while ($ids.Count -gt $n); [int](($all | Where-Object { $ids -contains $_.ProcessId } | Measure-Object -Property WorkingSetSize -Sum).Sum / 1MB)`;
      const mb = execFileSync("powershell", ["-NoProfile", "-Command", ps], { encoding: "utf8" }).trim();
      console.log(`INFO  memory: the app's process tree uses ${mb} MB (working set) after the day`);
    }
  } finally {
    killTree(app);
    await exitWithin(app, 10_000);
  }

  const db = open(dbFile);
  try {
    const sum = async (where: Record<string, unknown>) => Number((await db.inventoryLedger.aggregate({ where: { materialId: ids.rice, ...where }, _sum: { qty: true } }))._sum.qty ?? 0);
    const sale1 = await sum({ sourceId: order1, txnType: "SALE_CONSUMPTION" });
    const sale2 = await sum({ sourceId: order2, txnType: "SALE_CONSUMPTION" });
    const waste = await sum({ txnType: "WASTAGE" });
    const onHand = await sum({});
    check("day: stock to the gram: order 1 consumed 0.4 kg once, the voided bowl 0.2 kg as waste only, 9.4 kg left", Math.abs(sale1 + 0.4) < 1e-9 && sale2 === 0 && Math.abs(waste + 0.2) < 1e-9 && Math.abs(onHand - 9.4) < 1e-9, `sale1=${sale1} sale2=${sale2} waste=${waste} onHand=${onHand}`);
    const paid = await db.payment.aggregate({ where: { orderId: order1, status: { in: ["SUCCESS", "PARTIAL"] } }, _sum: { amount: true } });
    const refunds = await db.refund.aggregate({ where: { payment: { orderId: order1 } }, _sum: { amount: true } });
    const kotCount = await db.kot.count({ where: { orderId: order1 } });
    check("day: order 1 collected exactly its 462 total, one KOT, refund 50 recorded", Number(paid._sum.amount) === 462 && kotCount === 1 && Number(refunds._sum.amount) === 50, `paid=${paid._sum.amount} kots=${kotCount} refunds=${refunds._sum.amount}`);
    const audit = await db.auditLog.findFirst({ where: { entityType: "OrderItem", action: "VOID", outletId: ids.outlet } });
    const after = JSON.parse(audit?.after ?? "{}") as { approvedById?: string; reason?: string; wasted?: boolean };
    check("day: audit trail names the approving manager, the reason and the waste choice", after.approvedById === ids.manager && after.reason === "dropped" && after.wasted === true);
    const integrity = await db.$queryRawUnsafe<{ integrity_check: string }[]>("PRAGMA integrity_check");
    check("day: database integrity ok after the day", integrity[0]?.integrity_check === "ok");
  } finally {
    await db.$disconnect();
  }
}

// ---------------- 4. asar integrity ----------------
async function verifyAsarIntegrity() {
  const copy = path.join(work, isMac ? "tampered.app" : "tampered");
  fs.cpSync(unpacked, copy, { recursive: true, verbatimSymlinks: true }); // macOS frameworks are symlink-heavy
  const asar = asarIn(copy);
  const buf = fs.readFileSync(asar);
  const at = buf.indexOf(Buffer.from("Aharos refuses to start with debugging switches"));
  if (at < 0) return check("tampered app.asar is rejected", false, "marker string not found in app.asar");
  buf[at] = "X".charCodeAt(0); // same length: only the content hash changes
  fs.writeFileSync(asar, buf);
  const dataDir = path.join(work, "tamper-data");
  const p = spawn(binaryIn(copy), [], { env: appEnv(dataDir), stdio: "ignore", windowsHide: true, detached: !isWin });
  const code = await exitWithin(p, 20_000);
  killTree(p);
  check("tampered app.asar is rejected (embedded integrity)", code !== null && code !== 0 && !fs.existsSync(path.join(dataDir, "config.json")), `exit=${code}`);
}

async function main() {
  if (!isWin && !isMac) throw new Error("desktop:verify runs on Windows or macOS (the packaged targets)");
  if (!fs.existsSync(EXE)) throw new Error(`${path.relative(root, EXE)} not found; run npm run desktop:pack first`);
  let completed = false;
  try {
    await verifyFuses();
    await verifyUpgrade();
    await verifyLifecycle();
    await verifyRestaurantDay();
    await verifyFirstRun();
    await verifyEarlyCrash();
    await verifyAttacks();
    await verifyAsarIntegrity();
    completed = true;
  } finally {
    // A failed run keeps its disposable data folders: their logs (logs/main.log, logs/server.log) are the
    // only record of why the packaged app did not start (a lost log once left a start-up timeout unexplained).
    if (completed && results.every((r) => r.ok)) fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
    else console.log(`Kept the test data and app logs for inspection: ${work}`);
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} packaged-app checks passed`);
  if (failed.length) process.exit(1);
}

main().catch((e) => {
  console.error(`desktop:verify failed: ${(e as Error).message}`);
  process.exit(1);
});
