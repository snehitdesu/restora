/**
 * Aharos desktop — Electron main process.
 *
 * Owns windows, the local data directory, child processes, backups and hardware.
 * Contains NO business logic: orders, payments, inventory, RBAC etc. all stay in
 * the unchanged Next.js server, which the app window talks to over loopback HTTP.
 * See docs/desktop-architecture.md.
 */
import { app, BrowserWindow, Menu, Notification, dialog, ipcMain, net, powerMonitor, safeStorage, session, shell, type IpcMainEvent, type IpcMainInvokeEvent, type MenuItemConstructorOptions } from "electron";
import { randomBytes, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { SESSION_COOKIE } from "@/constants/auth";
import { dataPaths, ensureDirs, loadOrCreateConfig, openPrintStationToken, prismaEngineFile, readOrRecoverSecret, saveConfig, sealPrintStationToken, type DataPaths, type DesktopConfig, type SecretCodec } from "./config";
import { createLogger, type Logger } from "./log";
import { appOrigin, childEnv, hasDebugSwitch, isAllowedRendererRequest, isAppUrl, mayReloadAfterCrash, parseReauthReply, restoreAuthorizationFrom, splitStarterChoice, validatePrinterName, validateSetupInput, type ReauthOutcome, type RestoreAuthorization } from "./policy";
import { AharosServer, anyFreePort, DbTool, DbToolError, portFree } from "./processes";
import { listPrinters, MockPrinterDriver, SystemPrinterDriver, testPage, type PrinterDriver } from "./hardware";
import { agentCaller, PrintAgent } from "./printAgent";
import { applyOutcome, BackupLock, BackupScheduler, intervalHours, readStatusFile, secondaryStatus, writeStatusFile, type BackupOutcome, type BackupStatusFile } from "./backupSchedule";
import { sqliteUrl } from "../runtime/backup";
import { swapInDatabase } from "../runtime/restore";
import type { FirstRunResult } from "../runtime/firstRun";
import { HEALTH_INTERVAL_MS, OfflineCounter, STATUS_INTERVAL_MS, type Person } from "./offlineCounter";
import { CHECK_INTERVAL_MS, FIRST_CHECK_DELAY_MS, INSTALLER_ARGS, SNOOZE_MS, cleanOldInstallers, shouldPrompt, downloadInstaller, fetchLatest, newerRelease, updateOrigin, type LatestRelease } from "./updater";
import { DATA_OWNERSHIP_TEXT, cloudStartUrl, needsModeChoice, nextPrintStation, reconnectDelayMs, resolveDesktopMode, validateModeChoice, type ResolvedMode } from "./cloudMode";

const T0 = Date.now();
/** A clean quit takes a backup unless one succeeded this recently (closing time is the backup that matters most). */
const QUIT_BACKUP_UNLESS_WITHIN_MS = 30 * 60 * 1000;
/** Quitting never hangs on a backup longer than this; an unfinished one stays a .partial file and never counts. */
const QUIT_BACKUP_TIMEOUT_MS = 90 * 1000;
const INTERVAL_CHOICES = [2, 4, 6, 12];

// ---------------- process-level setup (before ready) ----------------

// The installed app never runs with a debugger attached. Node's --inspect /
// NODE_OPTIONS / ELECTRON_RUN_AS_NODE are disabled by Electron fuses
// (electron-builder.yml); Chromium's remote-debugging switches cannot be fused
// off and would hand the signed-in renderer (session cookie) to any local
// process, so a packaged build refuses to start with them.
if (app.isPackaged && hasDebugSwitch(process.argv)) {
  console.error("Aharos refuses to start with debugging switches");
  app.exit(1);
}

// Tests and multi-install setups may point the app at another data directory.
const dataRoot = process.env.AHAROS_DATA_DIR ? path.resolve(process.env.AHAROS_DATA_DIR) : path.join(app.getPath("appData"), "Aharos");
app.setPath("userData", dataRoot);
if (process.platform === "win32") app.setAppUserModelId("com.aharos.desktop"); // taskbar grouping / notifications (Windows only)
app.enableSandbox(); // every renderer is sandboxed, whatever its webPreferences say
// The server listens on 127.0.0.1 only. Without this, Chromium tries [::1] first for
// "localhost", where another local process could listen and receive the app's traffic.
app.commandLine.appendSwitch("host-resolver-rules", "MAP localhost 127.0.0.1");

/** Reads the desktop Google client written at build time (server/google-desktop.json). Anything else = not configured. */
export function readGoogleDesktopConfig(dir: string): Record<string, string> {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dir, "google-desktop.json"), "utf8")) as { id?: unknown; secret?: unknown };
    if (typeof raw.id === "string" && typeof raw.secret === "string" && raw.id && raw.secret) {
      return { GOOGLE_DESKTOP_CLIENT_ID: raw.id, GOOGLE_DESKTOP_CLIENT_SECRET: raw.secret };
    }
  } catch {
    /* no file: Google sign-in stays off */
  }
  return {};
}
const serverDir = app.isPackaged ? path.join(process.resourcesPath, "server") : path.join(__dirname, "..", "server");
const staticDir = path.join(__dirname, "static");
const iconPath = path.join(staticDir, "icon.png");
const isMac = process.platform === "darwin";

/** Prisma's native query engine inside the server payload, if this platform has a known file name. */
function prismaEngineEnv(): Record<string, string> {
  const name = prismaEngineFile(process.platform, process.arch);
  const engine = name ? path.join(serverDir, "node_modules", ".prisma", "client", name) : "";
  return engine && fs.existsSync(engine) ? { PRISMA_QUERY_ENGINE_LIBRARY: engine } : {};
}

let paths: DataPaths;
let log: Logger;
let config: DesktopConfig;
let server: AharosServer | null = null;
let mainWindow: BrowserWindow | null = null;
let splash: BrowserWindow | null = null;
let origin = "";
/** V6 increment 16: "local" (own database and server) or "cloud" (thin client of a hosted restaurant; cloudMode.ts). */
let desktopMode: ResolvedMode = { mode: "local" };
const cloud = () => desktopMode.mode === "cloud";
/** Plain http is accepted for a cloud address only from an unpackaged build pointed at a loopback test server. */
const allowLoopbackHttp = () => !app.isPackaged;
let quitting = false;
let restoring = false;
let printAgent: PrintAgent | null = null;
/** rc.10: the cloud restaurant's address (cloud mode); `origin` becomes the counter engine's while billing offline. */
let cloudHome = "";
let offlineBilling: OfflineCounter | null = null;
let offlineEngine: AharosServer | null = null;
let offlinePrintAgent: PrintAgent | null = null;
/** The OS key store (DPAPI on Windows) used for the install secret and the print-station token. */
let codec: SecretCodec;
/** One backup at a time: scheduled, manual, on quit, and the restore flow. */
const backupLock = new BackupLock();
let scheduler: BackupScheduler | null = null;
/** Per launch, given only to the server process: authenticates the print agent (api/desktop/print-agent). */
const printAgentToken = randomBytes(32).toString("hex");
const timings: Record<string, number> = {};
const mark = (k: string) => (timings[k] = Date.now() - T0);

if (!app.requestSingleInstanceLock()) {
  // exit, not quit: a quitting browser process writes Chromium's "Local State" on its way out, and on a brand-new
  // install that file did not exist yet: the second launch stored ITS own safeStorage key there, so the running
  // instance's secret could no longer be decrypted after a restart (desktop:verify 2026-10-25).
  app.exit(0);
} else {
  app.on("second-instance", () => {
    const w = mainWindow ?? splash;
    if (w) {
      if (w.isMinimized()) w.restore();
      w.focus();
    }
  });
  app.whenReady().then(boot).catch((e) => fatal("RESTORA could not start", e));
}

// ---------------- security: every webContents ----------------

function staticUrl(file: string) {
  return pathToFileURL(path.join(staticDir, file)).href;
}

function installSecurity() {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  ses.setPermissionCheckHandler(() => false);
  // The app window may only talk to the local Aharos server; local pages only to their own files.
  const staticPrefix = pathToFileURL(staticDir).href + "/";
  ses.webRequest.onBeforeRequest((details, cb) => {
    const url = details.url;
    const allowed = url.startsWith("file:") ? url.startsWith(staticPrefix) : origin !== "" && isAllowedRendererRequest(url, origin);
    if (!allowed) log?.warn(`Blocked renderer request to ${url.slice(0, 200)}`);
    cb({ cancel: !allowed });
  });

  app.on("web-contents-created", (_e, contents) => {
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("will-attach-webview", (e) => e.preventDefault());
    const guard = (e: { preventDefault(): void }, url: string) => {
      if (contents === mainWindow?.webContents && isAppUrl(url, origin)) return;
      e.preventDefault();
      log?.warn(`Blocked navigation to ${url.slice(0, 200)}`);
    };
    contents.on("will-navigate", guard);
    contents.on("will-redirect", guard);
    // A page that cannot load leaves a blank window: make it visible in the logs.
    contents.on("did-fail-load", (_e, code, description, url, isMainFrame) => {
      if (isMainFrame && code !== -3) log?.error(`Page failed to load: ${url.slice(0, 200)} (${description})`); // -3 = aborted by a newer navigation
    });
  });
}

const secureWebPreferences = (preload?: string) => ({
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  nodeIntegrationInWorker: false,
  webSecurity: true,
  allowRunningInsecureContent: false,
  spellcheck: false,
  devTools: !app.isPackaged,
  ...(preload ? { preload } : {}),
});

/** IPC handlers only answer the windows they were made for. */
function fromApp(e: IpcMainInvokeEvent) {
  // Cloud mode: the window shows a remote site and has no preload bridge; no local capability is ever answered.
  if (cloud()) throw new Error("Unauthorized IPC sender");
  const url = e.senderFrame?.url ?? "";
  if (!isAppUrl(url, origin) || e.sender !== mainWindow?.webContents) throw new Error("Unauthorized IPC sender");
}

// ---------------- windows ----------------

function createSplash() {
  splash = new BrowserWindow({
    width: 460, height: 300, frame: false, resizable: false, show: false, center: true,
    backgroundColor: "#24180f", title: "RESTORA", icon: iconPath,
    webPreferences: secureWebPreferences(),
  });
  splash.once("ready-to-show", () => splash?.show());
  void splash.loadURL(staticUrl("splash.html"));
}

function setSplashStatus(text: string) {
  if (!splash || splash.isDestroyed()) return;
  void splash.webContents.executeJavaScript(`document.getElementById("status").textContent = ${JSON.stringify(text)};`).catch(() => undefined);
}

function closeSplash() {
  if (splash && !splash.isDestroyed()) splash.destroy();
  splash = null;
}

/** First run: collect restaurant + owner details and call the Phase 5A bootstrap through the DB tool. */
function runSetupWizard(tool: DbTool): Promise<void> {
  return new Promise((resolve, reject) => {
    const setupUrl = staticUrl("setup.html");
    const win = new BrowserWindow({
      width: 980, height: 740, minWidth: 640, minHeight: 600, show: false, center: true,
      title: "Set up RESTORA", icon: iconPath, backgroundColor: "#f6f0e4", autoHideMenuBar: true,
      webPreferences: secureWebPreferences(path.join(__dirname, "preload-setup.js")),
    });
    win.setMenu(null);
    let done = false;
    const fromSetup = (e: IpcMainInvokeEvent) => {
      if (e.sender !== win.webContents || e.senderFrame?.url !== setupUrl) throw new Error("Unauthorized IPC sender");
    };
    const cleanup = () => {
      ipcMain.removeHandler("setup:defaults");
      ipcMain.removeHandler("setup:submit");
      ipcMain.removeHandler("setup:finish");
    };
    ipcMain.handle("setup:defaults", (e) => {
      fromSetup(e);
      // setup.js asks for its defaults as soon as it runs: the page loaded, its script ran and the bridge answered.
      log.info("Setup wizard loaded (setup.html, bridge ready)");
      return { timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Kolkata", currency: "INR", version: app.getVersion() };
    });
    let creating = false;
    ipcMain.handle("setup:submit", async (e, raw: unknown) => {
      fromSetup(e);
      if (creating || done) return { ok: false, message: "Setup is already in progress" };
      const { input, starterMenu } = splitStarterChoice(raw);
      const v = validateSetupInput(input);
      if (!v.ok) return { ok: false, message: "Please check the highlighted fields", fieldErrors: v.fieldErrors };
      creating = true;
      try {
        const r = await tool.call<FirstRunResult>("bootstrap", { input: v.value, starterMenu });
        done = true;
        log.info(`First-run setup completed for ${r.ownerEmail}`);
        if (r.starter && "error" in r.starter) log.warn(`Coders' Cafe menu not imported: ${r.starter.error}`);
        else if (r.starter) log.info(`Coders' Cafe menu imported: ${r.starter.items} items, tables ${r.starter.tablesCreated.join(", ")}`);
        // The recovery codes go to the wizard only (shown once); the log records how many, never the codes.
        if ("error" in r.recovery) log.warn(`Owner recovery codes not issued: ${r.recovery.error}`);
        else log.info(`Owner recovery codes issued: ${r.recovery.codes.length}`);
        return {
          ok: true,
          ownerEmail: r.ownerEmail,
          starterError: r.starter && "error" in r.starter ? r.starter.error : undefined,
          recoveryCodes: "codes" in r.recovery ? r.recovery.codes : undefined,
        };
      } catch (err) {
        const d = err instanceof DbToolError ? err.detail : { name: "Error", message: (err as Error).message };
        log.warn(`Setup rejected: ${d.name}`);
        return { ok: false, message: d.message, fieldErrors: d.fieldErrors };
      } finally {
        creating = false;
      }
    });
    ipcMain.handle("setup:finish", (e) => {
      fromSetup(e);
      if (!done) return false;
      cleanup();
      createSplash(); // before destroying this window, so the app never has zero windows (would quit)
      win.destroy();
      resolve();
      return true;
    });
    win.on("closed", () => {
      cleanup();
      if (!done) reject(new SetupCancelled());
      else resolve();
    });
    win.once("ready-to-show", () => {
      closeSplash();
      win.show();
    });
    void win.loadURL(setupUrl);
  });
}
class SetupCancelled extends Error {}

/**
 * The restaurant-mode page (V6 increment 16): "local restaurant on this computer" or "connect to a RESTORA cloud
 * restaurant", with the data-ownership text. On a brand-new install it comes before anything is created (a cloud
 * computer never gets a database); from the menu it switches mode, moving and merging nothing, and restarts RESTORA.
 * The choice is validated here (cloudMode.validateModeChoice); only `mode` and `cloudOrigin` are ever written.
 */
let modeWindow: BrowserWindow | null = null;

function runModeChoice(firstRun: boolean): Promise<void> {
  if (modeWindow && !modeWindow.isDestroyed()) {
    modeWindow.focus();
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const modeUrl = staticUrl("mode.html");
    const win = (modeWindow = new BrowserWindow({
      width: 900, height: 640, minWidth: 640, minHeight: 520, show: false, center: true,
      title: "RESTORA restaurant mode", icon: iconPath, backgroundColor: "#f6f0e4", autoHideMenuBar: true,
      webPreferences: secureWebPreferences(path.join(__dirname, "preload-mode.js")),
    }));
    win.setMenu(null);
    let done = false;
    const fromMode = (e: IpcMainInvokeEvent) => {
      if (e.sender !== win.webContents || e.senderFrame?.url !== modeUrl) throw new Error("Unauthorized IPC sender");
    };
    const cleanup = () => {
      ipcMain.removeHandler("mode:info");
      ipcMain.removeHandler("mode:choose");
    };
    ipcMain.handle("mode:info", (e) => {
      fromMode(e);
      return { firstRun, mode: desktopMode.mode === "cloud" ? "cloud" : "local", origin: desktopMode.mode === "cloud" ? desktopMode.origin : null, hasPrintStation: Boolean(config.printStation), text: DATA_OWNERSHIP_TEXT };
    });
    ipcMain.handle("mode:choose", async (e, raw: unknown) => {
      fromMode(e);
      if (done) return { ok: false, message: "Already chosen" };
      const v = validateModeChoice(raw, { allowLoopbackHttp: allowLoopbackHttp() });
      if (!v.ok) return { ok: false, message: v.error };
      if (!firstRun) {
        const r = await dialog.showMessageBox(win, {
          type: "question", buttons: ["Switch and restart RESTORA", "Cancel"], defaultId: 1, cancelId: 1, title: "Switch restaurant mode",
          message: v.value.mode === "cloud" ? `Connect this computer to ${v.value.origin}?` : "Use this computer's local restaurant?",
          detail: DATA_OWNERSHIP_TEXT.switching,
        });
        if (r.response !== 0) return { ok: false, message: "Nothing was changed" };
      }
      const station = nextPrintStation(config.cloudOrigin, v.value);
      config.mode = v.value.mode;
      if (v.value.mode === "cloud") config.cloudOrigin = v.value.origin;
      if (station === "set" && v.value.mode === "cloud" && v.value.printStationToken) config.printStation = sealPrintStationToken(v.value.printStationToken, codec);
      if (station === "clear") delete config.printStation;
      saveConfig(paths.config, config);
      log.info(`Restaurant mode set to ${v.value.mode}${v.value.mode === "cloud" ? ` (${v.value.origin})` : ""}${firstRun ? " at first run" : ""}; print station ${station === "set" ? "token saved" : station === "clear" ? "none" : "kept"}`);
      done = true;
      cleanup();
      if (firstRun) {
        createSplash(); // before destroying this window, so the app never has zero windows (would quit)
        win.destroy();
        resolve();
      } else {
        app.relaunch();
        app.quit(); // before-quit stops the local server (and takes the closing backup) when there is one
      }
      return { ok: true };
    });
    win.on("closed", () => {
      modeWindow = null;
      cleanup();
      if (!done && firstRun) reject(new SetupCancelled());
      else resolve();
    });
    win.once("ready-to-show", () => {
      if (firstRun) closeSplash();
      win.show();
    });
    void win.loadURL(modeUrl);
  });
}

function createMainWindow() {
  startUpdateChecks();
  const b = config.window;
  mainWindow = new BrowserWindow({
    width: b?.width ?? 1366, height: b?.height ?? 820, x: b?.x, y: b?.y,
    minWidth: 1024, minHeight: 700, show: false,
    title: "RESTORA", icon: iconPath, backgroundColor: "#f6f0e4", autoHideMenuBar: true,
    // Cloud mode: a remote page never gets the local bridge (backups, local printing): no preload at all.
    webPreferences: cloud() ? secureWebPreferences() : secureWebPreferences(path.join(__dirname, "preload-app.js")),
  });
  const win = mainWindow;
  win.once("ready-to-show", () => {
    if (config.window?.maximized ?? true) win.maximize();
    win.show();
    closeSplash();
    mark("windowShown");
  });
  win.webContents.once("did-finish-load", () => {
    mark("firstPageLoaded");
    log.info(`Startup timings (ms since launch): ${JSON.stringify(timings)}`);
    try {
      fs.appendFileSync(path.join(paths.logs, "startup.jsonl"), JSON.stringify({ at: new Date().toISOString(), version: app.getVersion(), ...timings }) + "\n");
    } catch {
      /* ignore */
    }
  });
  win.on("close", () => {
    const max = win.isMaximized();
    const r = win.getNormalBounds();
    config.window = { x: r.x, y: r.y, width: r.width, height: r.height, maximized: max };
    saveConfig(paths.config, config);
  });
  // A page process that dies (out of memory, GPU fault) would leave a blank till: reload it, unless it keeps crashing.
  const crashes: number[] = [];
  win.webContents.on("render-process-gone", (_e, details) => {
    log.error(`The RESTORA window's page stopped: ${details.reason} (exit code ${details.exitCode})`);
    if (details.reason === "clean-exit" || win.isDestroyed()) return;
    const now = Date.now();
    if (mayReloadAfterCrash(crashes, now)) {
      crashes.push(now);
      win.webContents.reload();
      return;
    }
    dialog.showErrorBox("RESTORA's screen keeps stopping", "The screen stopped several times in a few minutes. Close RESTORA and open it again; if it happens again, restart the computer. Orders and payments already saved are kept by RESTORA's local server, not by the screen.");
  });
  win.on("closed", () => (mainWindow = null));
  // Mouse back / forward buttons (Windows "app-command") move through RESTORA's pages like a browser (UX fix list 2026-11-25).
  win.on("app-command", (_e, cmd) => {
    const nav = win.webContents.navigationHistory;
    if (cmd === "browser-backward" && nav.canGoBack()) nav.goBack();
    else if (cmd === "browser-forward" && nav.canGoForward()) nav.goForward();
  });
  if (cloud()) {
    watchCloudConnection(win);
    void win.loadURL(cloudStartUrl(origin)).catch(() => undefined); // a failure is handled by did-fail-load
  } else void win.loadURL(`${origin}/`);
}

/**
 * Cloud mode without a connection: never a blank window and never local data. The window shows offline.html (a
 * static page of this app) and RESTORA tries the hosted address again on its own (5 s, 10 s, ... every minute); when
 * it answers, the window goes back to it. Nothing is stored or queued here: work resumes where the server left it.
 */
function watchCloudConnection(win: BrowserWindow) {
  let attempt = 0;
  let timer: NodeJS.Timeout | null = null;
  const offlineUrl = staticUrl("offline.html");
  const retry = () => {
    timer = null;
    if (win.isDestroyed() || offlineBilling?.isOffline) return; // offline billing owns the window until it is back
    void net.fetch(cloudStartUrl(cloudHome), { method: "HEAD", cache: "no-store" }).then(
      (r) => {
        if (r.status < 500) {
          attempt = 0;
          log.info("RESTORA cloud reachable again");
          void win.loadURL(cloudStartUrl(cloudHome)).catch(() => undefined);
        } else schedule();
      },
      () => schedule(),
    );
  };
  const schedule = () => {
    if (timer || win.isDestroyed()) return;
    timer = setTimeout(retry, reconnectDelayMs(attempt++));
  };
  win.webContents.on("did-fail-load", (_e, code, description, url, isMainFrame) => {
    if (!isMainFrame || code === -3 || url.startsWith("file:")) return; // -3: aborted by a newer navigation
    if (offlineBilling?.isOffline) return; // the counter engine's page, not the cloud
    log.warn(`RESTORA cloud not reachable (${description}); showing the offline page and retrying`);
    void win.loadURL(offlineUrl).catch(() => undefined);
    schedule();
  });
  win.on("closed", () => timer && clearTimeout(timer));
}

// ---------------- boot ----------------

async function boot() {
  paths = dataPaths(app.getPath("userData"));
  ensureDirs(paths);
  log = createLogger(paths.logs, !app.isPackaged);
  // A promise nobody awaited that fails is otherwise only a console warning nobody sees: keep it in the log file.
  process.on("unhandledRejection", (reason) => log.error(`Unhandled rejection in the main process: ${reason instanceof Error ? reason.stack ?? reason.message : String(reason)}`));
  log.info(`Aharos ${app.getVersion()} starting (packaged=${app.isPackaged}, electron=${process.versions.electron}, ${process.platform}-${process.arch})`);
  // A packaged macOS app takes its Dock icon from the bundle (icon.icns); the unpacked dev build would show Electron's.
  if (isMac && !app.isPackaged) app.dock?.setIcon(iconPath);
  installSecurity();
  buildMenu();
  createSplash();
  mark("splash");

  codec = {
    available: safeStorage.isEncryptionAvailable(),
    encrypt: (s) => safeStorage.encryptString(s).toString("base64"),
    decrypt: (v) => safeStorage.decryptString(Buffer.from(v, "base64")),
  };
  const loaded = loadOrCreateConfig(paths.config, codec);
  config = loaded.config;

  // V6 increment 16: a brand-new install chooses local or cloud before anything is created (again after an interrupted choice).
  if (needsModeChoice(config, fs.existsSync(paths.dbFile))) {
    try {
      await runModeChoice(true);
    } catch (e) {
      if (e instanceof SetupCancelled) {
        log.info("Mode choice closed before completion; exiting");
        app.exit(0);
        return;
      }
      throw e;
    }
  }
  desktopMode = resolveDesktopMode(config, { allowLoopbackHttp: allowLoopbackHttp() });
  if (desktopMode.mode === "misconfigured") {
    closeSplash();
    log.error(desktopMode.error);
    const r = await dialog.showMessageBox({
      type: "error", buttons: ["Choose the restaurant mode again", "Quit"], defaultId: 0, cancelId: 1, title: "RESTORA cannot start",
      message: "This computer's restaurant mode is not set up correctly.", detail: `${desktopMode.error}

${DATA_OWNERSHIP_TEXT.switching}`,
    });
    if (r.response === 0) {
      desktopMode = { mode: "local" };
      await runModeChoice(false).catch(() => undefined);
    }
    app.exit(0);
    return;
  }
  if (desktopMode.mode === "cloud") {
    // Thin client: no secret, no database, no migrations, no local server, no backups, no print agent.
    origin = desktopMode.origin;
    cloudHome = origin;
    log.info(`Cloud mode: ${origin} (nothing is stored on this computer)`);
    buildMenu();
    createMainWindow();
    startStationPrintAgent();
    startOfflineBilling();
    buildMenu(); // "Printing Status…" reflects whether this PC prints
    return;
  }

  const read = readOrRecoverSecret(paths.config, config, codec);
  config = read.config;
  buildMenu(); // again, now that the backup settings are known
  const authSecret = read.secret;
  if (read.recovered) log.warn("The install secret could not be decrypted (for example the previous run ended before the OS key store was saved); a new one was issued. Staff sign in again; re-enter any integration keys. The old config.json was kept as config.json.unreadable-*.");
  if (!(await portFree(config.port))) {
    const old = config.port;
    config.port = await anyFreePort();
    saveConfig(paths.config, config);
    log.warn(`Port ${old} is in use; Aharos now uses ${config.port}`);
  }
  origin = appOrigin(config.port);

  // Sign in with Google (desktop client): written by desktop/scripts/build.mjs from .env.desktop.local; absent = off.
  const googleDesktop = readGoogleDesktopConfig(serverDir);
  const serverEnv = childEnv(process.env, {
    ...googleDesktop,
    NODE_ENV: "production",
    NEXT_TELEMETRY_DISABLED: "1",
    DATABASE_URL: sqliteUrl(paths.dbFile),
    ...prismaEngineEnv(),
    AUTH_SECRET: authSecret, EXPORT_DIR: paths.exports, RATE_LIMIT_STORE: "memory", AHAROS_DESKTOP: "1", AHAROS_INSTALL_ID: config.installId, AHAROS_SECURE_STORAGE: codec.available ? "1" : "0", AHAROS_PRINT_AGENT_TOKEN: printAgentToken,
    BACKUP_STATUS_FILE: paths.backupStatus });

  setSplashStatus("Checking restaurant database…");
  const tool = new DbTool(serverDir, toolEnv(), log);
  try {
    const mig = await tool.call<{ applied: string[]; backup: { file: string } | null }>("migrate", { backupDir: paths.backups });
    if (mig.applied.length) log.info(`Applied migrations: ${mig.applied.join(", ")}${mig.backup ? ` (backup ${mig.backup.file})` : ""}`);
    mark("migrated");
    const status = await tool.call<{ initialized: boolean; journalMode: string }>("status");
    log.info(`Database ready (journal=${status.journalMode}, initialized=${status.initialized})`);
    if (!status.initialized) {
      await runSetupWizard(tool);
      mark("setupDone");
    }

    setSplashStatus("Starting RESTORA…");
    // Close the DbTool before starting the server to release database locks.
    // The server process needs exclusive access to the database.
    await tool.close();

    server = new AharosServer(serverDir, serverEnv, config.port, log, onServerCrash);
    const ms = await server.start();
    mark("serverReady");
    log.info(`Aharos server ready on loopback in ${ms} ms`);
    createMainWindow();
    startPrintAgent();
    // Automatic verified backups while the app stays open (VACUUM INTO is safe while the server writes).
    startBackupSchedule();
  } catch (e) {
    if (e instanceof SetupCancelled) {
      log.info("Setup closed before completion; exiting");
      await tool.close();
      app.exit(0);
      return;
    }
    throw e;
  } finally {
    // Tool is closed earlier if startup succeeds; close again here only if an error occurred.
    if (tool) await tool.close().catch(() => {});
  }
}

function onServerCrash(restarted: boolean) {
  if (restarted) {
    log.warn("Aharos server restarted after a crash");
    mainWindow?.webContents.reload();
    return;
  }
  dialog.showErrorBox("RESTORA stopped working", `The RESTORA engine stopped repeatedly and could not be restarted.\n\nYour data is safe in:\n${paths.dataDir}\n\nLogs: ${paths.logs}`);
  app.exit(1);
}

function fatal(title: string, e: unknown) {
  const message = e instanceof DbToolError ? e.detail.message : e instanceof Error ? e.message : String(e);
  log?.error(`${title}: ${message}`);
  closeSplash();
  dialog.showErrorBox(title, `${message}\n\nNo data was deleted. Backups: ${paths?.backups ?? "-"}\nLogs: ${paths?.logs ?? "-"}`);
  app.exit(1);
}

// ---------------- backup / restore (main process only) ----------------

function toolEnv(): Record<string, string> {
  return childEnv(process.env, {
    NODE_ENV: "production",
    DATABASE_URL: sqliteUrl(paths.dbFile),
    ...prismaEngineEnv(),
    AHAROS_DB_FILE: paths.dbFile,
    AHAROS_MIGRATIONS_DIR: path.join(serverDir, "migrations"),
    AHAROS_APP_VERSION: app.getVersion(),
  });
}

async function withTool<T>(fn: (tool: DbTool) => Promise<T>): Promise<T> {
  const tool = new DbTool(serverDir, toolEnv(), log);
  try {
    return await fn(tool);
  } finally {
    await tool.close();
  }
}

const secondaryDir = (): string | null => config?.backup?.secondaryDir || null;
const backupIntervalHours = () => intervalHours(config?.backup?.intervalHours);

/** The status file, or (first start of this version) one seeded from config.json's last automatic backup. */
function currentBackupStatus(): BackupStatusFile {
  const s = readStatusFile(paths.backupStatus);
  if (s) return s;
  return { version: 1, updatedAt: new Date().toISOString(), intervalHours: backupIntervalHours(), backupDir: paths.backups, ...(config.lastAutoBackupAt ? { lastSuccessAt: config.lastAutoBackupAt } : {}) };
}

/** Write the status (always with the current settings). A failure to write is logged; the server then reports "unknown". */
function saveBackupStatus(s: BackupStatusFile) {
  try {
    writeStatusFile(paths.backupStatus, { ...s, intervalHours: backupIntervalHours(), backupDir: paths.backups, secondary: secondaryStatus(s.secondary, secondaryDir()) });
  } catch (e) {
    log.error(`Backup status could not be written: ${(e as Error).message}`);
  }
}

type BackupReply = { manifest: { file: string; sizeBytes: number }; rotated: string[]; secondary: { ok: true; dir: string; file: string } | { ok: false; dir: string; error: string } | null };

/** One verified backup (+ the second copy when configured), recorded in the status file. Call inside backupLock. */
async function takeBackup(reason: "auto" | "manual"): Promise<BackupOutcome> {
  const second = secondaryDir();
  let outcome: BackupOutcome;
  try {
    const r = await withTool((t) => t.call<BackupReply>("backup", { reason, backupDir: paths.backups, ...(second ? { secondaryDir: second } : {}) }));
    outcome = { ok: true, file: r.manifest.file, sizeBytes: r.manifest.sizeBytes, reason, secondary: r.secondary };
    log.info(`${reason === "auto" ? "Automatic" : "Manual"} backup ${r.manifest.file} verified${r.rotated.length ? `; rotated ${r.rotated.length}` : ""}`);
    if (r.secondary?.ok) log.info(`Second copy ${r.secondary.file} verified in ${r.secondary.dir}`);
    else if (r.secondary) log.error(`Second copy failed: ${r.secondary.error}`);
    if (reason === "auto") {
      config.lastAutoBackupAt = new Date().toISOString();
      saveConfig(paths.config, config);
    }
  } catch (e) {
    const message = e instanceof DbToolError ? e.detail.message : (e as Error).message;
    outcome = { ok: false, error: message, reason };
    log.error(`${reason === "auto" ? "Automatic" : "Manual"} backup failed: ${message}`);
  }
  saveBackupStatus(applyOutcome(currentBackupStatus(), outcome, new Date(), second));
  return outcome;
}

function startBackupSchedule() {
  scheduler?.stop();
  scheduler = new BackupScheduler({
    intervalMs: backupIntervalHours() * 60 * 60 * 1000,
    backup: () => takeBackup("auto"),
    lock: backupLock,
    canRun: () => Boolean(server) && !quitting && !restoring,
    status: currentBackupStatus,
    onNextDue: (at) => saveBackupStatus({ ...currentBackupStatus(), nextDueAt: at.toISOString(), updatedAt: new Date().toISOString() }),
  });
  scheduler.start();
  log.info(`Automatic backups every ${backupIntervalHours()} h${secondaryDir() ? `, copied to ${secondaryDir()}` : ""}`);
}
// A PC that slept past a due backup takes it soon after waking (registered once; the scheduler may be replaced).
app.whenReady().then(() => powerMonitor.on("resume", () => scheduler?.wake())).catch(() => undefined);

const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

async function backupNow() {
  // The menu exists from the first instant (on macOS it is always visible): no backup while the database is still being prepared.
  if (!server || restoring) {
    await dialog.showMessageBox({ type: "info", title: "RESTORA is busy", message: "Backups are available once RESTORA has finished starting or restoring." });
    return;
  }
  const o = await backupLock.run(() => takeBackup("manual"));
  scheduler?.wake(0); // the schedule counts from this backup
  if (!o.ok) {
    dialog.showErrorBox("Backup failed", `${o.error}\n\nNothing was deleted. Try again; if it fails again, call support.\nLogs: ${paths.logs}`);
    return;
  }
  const second = o.secondary ? (o.secondary.ok ? `\n\nCopied and verified on: ${o.secondary.dir}` : `\n\nThe copy to the backup drive FAILED: ${o.secondary.error}`) : "\n\nNo backup drive is set up (RESTORA → Choose Backup Drive Folder…).";
  await dialog.showMessageBox({ type: o.secondary && !o.secondary.ok ? "warning" : "info", title: "Backup complete", message: "Backup created and verified.", detail: `${o.file}\n${mb(o.sizeBytes)}\n\nFolder: ${paths.backups}${second}` });
}

async function showBackupStatus() {
  const s = currentBackupStatus();
  const when = (v?: string) => (v ? new Date(v).toLocaleString() : "never");
  const failed = s.lastFailureAt && (!s.lastSuccessAt || s.lastFailureAt > s.lastSuccessAt);
  const sec = s.secondary;
  const lines = [
    `Last successful backup: ${when(s.lastSuccessAt)}${s.lastFile ? ` (${s.lastFile}${s.lastSizeBytes ? `, ${mb(s.lastSizeBytes)}` : ""})` : ""}`,
    `Next automatic backup: ${s.nextDueAt ? when(s.nextDueAt) : "when RESTORA starts"} (every ${backupIntervalHours()} hours while RESTORA is open, and when it is closed)`,
    `Backups folder: ${paths.backups}`,
    failed ? `\nLAST BACKUP FAILED ${when(s.lastFailureAt)}: ${s.lastError ?? "unknown error"}` : "",
    sec ? `\nBackup drive folder: ${sec.dir}\nLast copy there: ${when(sec.lastSuccessAt)}${sec.lastFailureAt && (!sec.lastSuccessAt || sec.lastFailureAt > sec.lastSuccessAt) ? `\nLAST COPY FAILED ${when(sec.lastFailureAt)}: ${sec.lastError ?? "unknown error"}` : ""}` : "\nNo backup drive folder is set up: every backup is on this computer's disk only.",
  ];
  await dialog.showMessageBox({ type: failed ? "warning" : "info", title: "Backup status", message: failed ? "The last backup failed" : "Backups", detail: lines.filter(Boolean).join("\n") });
}

/** The Owner, with a fresh password confirmation, may change where backups go (a copy can leave the building). */
async function ownerAuthorizedForBackupSettings(): Promise<boolean> {
  const auth = await authorizeOwner("/api/system/backup-settings-authorization", "backup.settings");
  if (auth === "authorized") return true;
  if (auth !== "cancelled") {
    const detail = auth === "session_ended" ? "Sign in to RESTORA as the Owner on this computer, then try again." : auth === "forbidden" ? "Only the restaurant Owner can change backup settings." : "The password could not be confirmed. Nothing was changed.";
    await dialog.showMessageBox({ type: "warning", title: "Owner confirmation required", message: "Changing backup settings needs the Owner to confirm their password.", detail });
  }
  log.info(`Backup settings change not authorized: ${auth}`);
  return false;
}

async function chooseSecondaryFolder() {
  if (!server) return;
  if (!(await ownerAuthorizedForBackupSettings())) return;
  const opts = { title: "Choose the folder on the backup drive", properties: ["openDirectory", "createDirectory"] as const };
  const pick = mainWindow ? await dialog.showOpenDialog(mainWindow, { ...opts, properties: [...opts.properties] }) : await dialog.showOpenDialog({ ...opts, properties: [...opts.properties] });
  const dir = pick.filePaths[0];
  if (pick.canceled || !dir) return;
  const resolved = path.resolve(dir);
  const inside = (a: string, b: string) => {
    const rel = path.relative(b, a);
    return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
  };
  if (inside(resolved, paths.root)) {
    await dialog.showMessageBox({ type: "warning", title: "Choose another folder", message: "That folder is inside RESTORA's own data folder.", detail: "Choose a folder on a USB drive, an external disk or a network folder." });
    return;
  }
  if (path.parse(resolved).root.toLowerCase() === path.parse(paths.root).root.toLowerCase()) {
    const a = await dialog.showMessageBox({
      type: "warning", buttons: ["Choose another folder", "Use it anyway"], defaultId: 0, cancelId: 0, title: "Same drive",
      message: "This folder is on the same drive as RESTORA's data.",
      detail: `${resolved}\n\nIf this drive fails or the computer is stolen, the copies are lost with it. A USB drive or an external disk is safer.`,
    });
    if (a.response !== 1) return;
  }
  config.backup = { ...config.backup, secondaryDir: resolved };
  saveConfig(paths.config, config);
  saveBackupStatus(currentBackupStatus());
  buildMenu();
  log.info(`Second backup folder set to ${resolved}`);
  const now = await dialog.showMessageBox({ type: "info", buttons: ["Later", "Back Up Now"], defaultId: 1, cancelId: 0, title: "Backup drive folder set", message: "Every backup will now also be copied and verified here.", detail: `${resolved}\n\nTake a backup now to check that the copy works.` });
  if (now.response === 1) await backupNow();
}

async function stopUsingSecondaryFolder() {
  if (!secondaryDir()) {
    await dialog.showMessageBox({ type: "info", title: "Backup drive folder", message: "No backup drive folder is set up." });
    return;
  }
  if (!(await ownerAuthorizedForBackupSettings())) return;
  const was = secondaryDir();
  config.backup = { ...config.backup, secondaryDir: undefined };
  saveConfig(paths.config, config);
  saveBackupStatus(currentBackupStatus());
  buildMenu();
  log.info(`Second backup folder removed (was ${was}); copies already there were left in place`);
  await dialog.showMessageBox({ type: "info", title: "Backup drive folder", message: "Backups are no longer copied to the backup drive.", detail: `Copies already in ${was} were not deleted.` });
}

async function setBackupInterval(hours: number) {
  if (!server || hours === backupIntervalHours()) return buildMenu();
  if (!(await ownerAuthorizedForBackupSettings())) return buildMenu();
  config.backup = { ...config.backup, intervalHours: hours };
  saveConfig(paths.config, config);
  log.info(`Automatic backups now every ${hours} h`);
  startBackupSchedule();
  buildMenu();
}

/** Clean quit: one last backup (after the server has stopped writing) unless one is very recent. Never hangs the quit. */
async function backupOnQuit() {
  const run = backupLock.run(async () => {
    const last = currentBackupStatus().lastSuccessAt;
    if (last && Date.now() - Date.parse(last) < QUIT_BACKUP_UNLESS_WITHIN_MS) return;
    await takeBackup("auto");
  });
  await Promise.race([run, new Promise((r) => setTimeout(r, QUIT_BACKUP_TIMEOUT_MS))]).catch(() => undefined);
}

/** Restoring replaces today's data, so it requires an OWNER signed in on this terminal. */
async function signedInOwner(): Promise<string | null> {
  if (!origin) return null;
  const [cookie] = await session.defaultSession.cookies.get({ url: origin, name: SESSION_COOKIE });
  if (!cookie?.value) return null;
  const res = await fetch(`${server?.origin}/api/auth/me`, { headers: { cookie: `${SESSION_COOKIE}=${cookie.value}` } }).catch(() => null);
  if (!res?.ok) return null;
  const body = (await res.json()) as { data?: { user?: { email?: string }; access?: { roles?: string[]; isOrgWide?: boolean; isSuperAdmin?: boolean } } };
  const a = body.data?.access;
  return a && (a.isSuperAdmin || (a.isOrgWide && a.roles?.includes("OWNER"))) ? body.data?.user?.email ?? "owner" : null;
}

/** Ask the app window to show its password confirmation dialog for `scope`. Times out as "cancelled". */
function askRendererToReauth(scope: string, timeoutMs = 5 * 60_000): Promise<ReauthOutcome> {
  const win = mainWindow;
  if (!win || win.isDestroyed()) return Promise.resolve("cancelled");
  const id = randomUUID();
  return new Promise((resolve) => {
    const done = (o: ReauthOutcome) => {
      clearTimeout(timer);
      ipcMain.removeListener("aharos:reauthResult", onReply);
      resolve(o);
    };
    const onReply = (e: IpcMainEvent, raw: unknown) => {
      if (e.sender !== win.webContents || !isAppUrl(e.senderFrame?.url ?? "", origin)) return;
      const outcome = parseReauthReply(raw, id);
      if (outcome) done(outcome);
    };
    const timer = setTimeout(() => done("cancelled"), timeoutMs);
    ipcMain.on("aharos:reauthResult", onReply);
    win.show();
    win.focus();
    win.webContents.send("aharos:reauthRequest", { id, scope });
  });
}

/**
 * Server-side proof that the signed-in Owner has just re-entered their password
 * (fresh grant for `scope` on this terminal's session): restore, or changing where
 * backups go. The renderer only shows the dialog; the decision is always the
 * server's answer.
 */
async function authorizeOwner(apiPath: string, scope: "backup.restore" | "backup.settings"): Promise<RestoreAuthorization | "cancelled"> {
  const call = async (): Promise<RestoreAuthorization> => {
    if (!origin || !server) return "error";
    const [cookie] = await session.defaultSession.cookies.get({ url: origin, name: SESSION_COOKIE });
    if (!cookie?.value) return "session_ended";
    const res = await fetch(`${server.origin}${apiPath}`, { method: "POST", headers: { cookie: `${SESSION_COOKIE}=${cookie.value}` } }).catch(() => null);
    if (!res) return "error";
    return restoreAuthorizationFrom(res.status, await res.json().catch(() => null));
  };
  const first = await call();
  if (first !== "reauth_required") return first;
  const outcome = await askRendererToReauth(scope);
  if (outcome === "session_ended") return "session_ended";
  if (outcome !== "granted") return "cancelled";
  return call(); // exactly one retry
}

async function restoreFromBackup() {
  const owner = await signedInOwner();
  if (!owner) {
    await dialog.showMessageBox({ type: "warning", title: "Owner sign-in required", message: "Only the restaurant Owner can restore a backup.", detail: "Sign in to RESTORA as the Owner on this computer, then choose Restore again." });
    return;
  }
  const auth = await authorizeOwner("/api/system/restore-authorization", "backup.restore");
  if (auth !== "authorized") {
    if (auth !== "cancelled") {
      const detail = auth === "session_ended" ? "Your session has ended. Sign in again as the Owner, then choose Restore again." : auth === "forbidden" ? "Only the restaurant Owner can restore a backup." : "The password could not be confirmed. Nothing was changed.";
      await dialog.showMessageBox({ type: "warning", title: "Password confirmation required", message: "Restore needs the Owner to confirm their password.", detail });
    }
    log.info(`Restore not authorized: ${auth}`);
    return;
  }
  const opts = { title: "Choose a RESTORA backup", defaultPath: paths.backups, filters: [{ name: "RESTORA backup", extensions: ["db"] }], properties: ["openFile"] as const };
  const pick = mainWindow ? await dialog.showOpenDialog(mainWindow, { ...opts, properties: [...opts.properties] }) : await dialog.showOpenDialog({ ...opts, properties: [...opts.properties] });
  const file = pick.filePaths[0];
  if (pick.canceled || !file) return;
  try {
    const v = await withTool((t) => t.call<{ ok: boolean; error?: string; migrations?: string[]; organizations?: number; manifest?: { createdAt: string; reason: string; appVersion: string } }>("verify", { file }));
    if (!v.ok) throw new Error(`This backup cannot be restored: ${v.error}`);
    const answer = await dialog.showMessageBox({
      type: "warning", buttons: ["Cancel", "Restore"], defaultId: 0, cancelId: 0, title: "Restore backup",
      message: "Replace the current restaurant data with this backup?",
      detail: `${path.basename(file)}${v.manifest ? `\nCreated ${new Date(v.manifest.createdAt).toLocaleString()} (${v.manifest.reason}, v${v.manifest.appVersion})` : ""}\n\nThe current data is backed up first (pre-restore), so this can be undone.`,
    });
    if (answer.response !== 1) return;

    // No scheduled or manual backup may run while the database file is swapped (waits for one already running).
    const preFile = await backupLock.run(() => restoreLocked(file, owner));
    log.info("Restore completed");
    await dialog.showMessageBox({ type: "info", title: "Restore complete", message: "The backup was restored.", detail: `Previous data saved as ${preFile}` });
  } catch (e) {
    log.error(`Restore failed: ${(e as Error).message}`);
    dialog.showErrorBox("Restore failed", (e as Error).message);
  }
}

async function restoreLocked(file: string, owner: string): Promise<string> {
  restoring = true;
  try {
    // Stop writes first, so the pre-restore backup holds every committed transaction.
    await server?.stop();
    let preFile = "";
    try {
      const pre = await withTool((t) => t.call<{ manifest: { file: string } }>("backup", { reason: "pre-restore", backupDir: paths.backups }));
      preFile = pre.manifest.file;
      log.info(`Restore by ${owner}: pre-restore backup ${preFile}; restoring ${path.basename(file)}`);
      // Verifies the exact bytes swapped in; puts the pre-restore data back if the
      // restored database cannot be migrated to this version (desktop/runtime/restore.ts).
      await swapInDatabase({
        dbFile: paths.dbFile,
        candidate: file,
        fallback: path.join(paths.backups, preFile),
        verify: (f) => withTool((t) => t.call<{ ok: boolean; error?: string }>("verify", { file: f })),
        migrate: () =>
          withTool(async (t) => {
            await t.call("migrate", { backupDir: paths.backups });
            await t.call("status");
          }),
      });
    } finally {
      await server?.start();
      mainWindow?.loadURL(`${origin}/`);
    }
    return preFile;
  } finally {
    restoring = false;
  }
}

// ---------------- hardware IPC ----------------

/** Prints the server's Windows-printer jobs (automatic KOTs, receipts, test pages) silently (printAgent.ts). */
function startPrintAgent() {
  printAgent = new PrintAgent(printAgentDeps(agentCaller(() => server?.origin ?? null, printAgentToken)));
  printAgent.start();
}

/**
 * Cloud mode, a printing counter (Option A): print this outlet's jobs from the hosted site with the print-station
 * token. No "recover" step: the hosted server fails jobs that were claimed and never reported (ops/worker.ts).
 */
function startStationPrintAgent() {
  const token = openPrintStationToken(config, codec);
  if (!token) {
    if (config.printStation) log.error("This computer's print station token cannot be read (another Windows user, or the key store changed): enter it again under Restaurant Mode…");
    else log.info("Cloud mode without a print station: this computer does not print");
    return;
  }
  printAgent = new PrintAgent(printAgentDeps(agentCaller(() => cloudHome || origin, token)), { recoverOnStart: false });
  printAgent.start();
  log.info(`Print station active: printing this outlet's jobs from ${origin}`);
}

function printAgentDeps(call: ReturnType<typeof agentCaller>): ConstructorParameters<typeof PrintAgent>[0] {
  return {
    call,
    listPrinters: async () => {
      const wc = mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : null;
      if (!wc) throw new Error("no app window to read the Windows printers from");
      return (await listPrinters(wc)).map((p) => p.name);
    },
    print: async (job) => {
      const r = await new SystemPrinterDriver(job.printerName, "ticket").print({ kind: job.kind === "KOT" ? "kot" : job.kind === "TEST" ? "test" : "receipt", title: `RESTORA ${job.kind}`, html: job.html });
      return r.ok ? { ok: true, simulated: r.simulated } : { ok: false, error: r.error, retryable: r.retryable };
    },
    log,
  };
}

/** Cloud mode: what this counter's printing is doing (no token, last contact, last print, last problem). */
async function showPrintingStatus() {
  if (!printAgent) {
    await dialog.showMessageBox({
      type: "info", title: "Printing", message: "This computer does not print.",
      detail: "To print bills and kitchen tickets on this computer's printer, the Owner creates a print station on the RESTORA website (Settings → Terminals → Print stations) and you paste its token here under RESTORA → Restaurant Mode….",
    });
    return;
  }
  const st = printAgent.status();
  const when = (d: Date | null) => (d ? d.toLocaleString() : "not yet");
  // The exact names the Owner types for this counter's printer on the website (Settings → Printers).
  const wc = mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : null;
  const names = wc ? await listPrinters(wc).then((ps) => ps.map((p) => p.name), () => [] as string[]) : [];
  await dialog.showMessageBox({
    type: st.problem ? "warning" : "info", title: "Printing", message: st.problem ? "Printing has a problem" : "Printing is working",
    detail: [`Connected to: ${origin}`, `Last contact with the print queue: ${when(st.lastContactAt)}`, `Last print sent to Windows: ${when(st.lastPrintAt)} (${st.printed} this session)`, st.problem ? `Problem: ${st.problem}` : "", `Windows printers on this computer: ${names.length ? names.join(", ") : "none found"}`].filter(Boolean).join("\n"),
  });
}

function printerDriver(name: string | null): PrinterDriver {
  return name ? new SystemPrinterDriver(name) : new MockPrinterDriver(paths.printSpool);
}

ipcMain.handle("aharos:info", (e) => {
  fromApp(e);
  return { desktop: true, version: app.getVersion(), platform: process.platform };
});
/** Sign in with Google: the ONLY external address the app window may open is Google's own sign-in page (https). */
export function isGoogleSignInUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && u.hostname === "accounts.google.com" && u.username === "" && u.password === "";
  } catch {
    return false;
  }
}
ipcMain.handle("aharos:openGoogleSignIn", async (e, url: unknown) => {
  fromApp(e);
  if (typeof url !== "string" || !isGoogleSignInUrl(url)) throw new Error("Only Google's sign-in address can be opened from RESTORA");
  await shell.openExternal(url);
  return { opened: true };
});
ipcMain.handle("aharos:printers", async (e) => {
  fromApp(e);
  return listPrinters(e.sender);
});
ipcMain.handle("aharos:testPrint", async (e, raw: unknown) => {
  fromApp(e);
  const name = validatePrinterName(raw);
  if (name && !(await listPrinters(e.sender)).some((p) => p.name === name)) throw new Error("Unknown printer");
  const result = await printerDriver(name).print(testPage(app.getVersion()));
  log.info(`Test print: ${JSON.stringify(result)}`);
  return result;
});

/** Open the owner recovery page in the main window. It only navigates: every check is the server's. */
async function openOwnerRecovery() {
  if (!mainWindow || mainWindow.isDestroyed() || !origin) return;
  if (await signedInOwner()) {
    await dialog.showMessageBox(mainWindow, { type: "info", title: "Owner account recovery", message: "You are signed in as an owner.", detail: "To change your password or create recovery codes, open Account security from the menu under your name." });
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  await mainWindow.loadURL(`${origin}/recover/support`).catch((e) => log.warn(`Owner recovery page could not be opened: ${e instanceof Error ? e.message : String(e)}`));
}

// ---------------- rc.10 offline billing (cloud mode) ----------------
// desktop/main/offlineCounter.ts decides; this wires it to the engine, the window and the printer. The counter's engine
// runs on its OWN database (<data>/offline/offline.db), never a local-mode restaurant's.

function offlinePaths() {
  const root = path.join(paths.root, "offline");
  return { root, dbFile: path.join(root, "data", "offline.db"), backups: path.join(root, "backups"), state: path.join(root, "state.json"), person: path.join(root, "person.json") };
}

function startOfflineBilling() {
  const token = openPrintStationToken(config, codec);
  if (!token || (!app.isPackaged && !process.env.AHAROS_OFFLINE_DEV)) return; // a counter without a station never bills offline
  const op = offlinePaths();
  for (const d of [path.dirname(op.dbFile), op.backups]) fs.mkdirSync(d, { recursive: true });
  const engineToken = randomBytes(32).toString("hex");
  const engineSecret = randomBytes(32).toString("hex");
  const engineEnv = (extra: Record<string, string> = {}) => childEnv(process.env, {
    NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1", DATABASE_URL: sqliteUrl(op.dbFile), ...prismaEngineEnv(),
    AHAROS_DB_FILE: op.dbFile, AHAROS_MIGRATIONS_DIR: path.join(serverDir, "migrations"), AHAROS_APP_VERSION: app.getVersion(), ...extra,
  });
  let starting: Promise<string> | null = null;
  const ensureEngine = () => (starting ??= (async () => {
    const tool = new DbTool(serverDir, engineEnv(), log);
    try {
      await tool.call("migrate", { backupDir: op.backups });
    } finally {
      await tool.close().catch(() => undefined);
    }
    const port = await anyFreePort();
    offlineEngine = new AharosServer(serverDir, engineEnv({
      AUTH_SECRET: engineSecret, RATE_LIMIT_STORE: "memory", AHAROS_DESKTOP: "1", AHAROS_OFFLINE_COUNTER: "1",
      AHAROS_PRINT_AGENT_TOKEN: engineToken, AHAROS_OFFLINE_STATE_FILE: op.state, AHAROS_INSTALL_ID: config.installId, AHAROS_SECURE_STORAGE: codec.available ? "1" : "0", EXPORT_DIR: path.join(op.root, "exports"),
    }), port, log, (restarted) => log.error(`Offline billing engine stopped (${restarted ? "restarted" : "not restarted"})`));
    await offlineEngine.start();
    log.info(`Offline billing engine ready on loopback (${offlineEngine.origin})`);
    return offlineEngine.origin;
  })().catch((e) => { starting = null; throw e; }));
  const engine = async (body: Record<string, unknown>) => {
    const base = offlineEngine?.origin ?? (await ensureEngine());
    const res = await fetch(`${base}/api/desktop/offline-engine`, { method: "POST", headers: { authorization: `Bearer ${engineToken}`, "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(120_000) });
    const json = (await res.json().catch(() => null)) as { ok?: boolean; data?: unknown; error?: { message?: string } } | null;
    if (!res.ok || !json?.ok) throw new Error(`offline engine answered ${res.status}${json?.error?.message ? `: ${json.error.message}` : ""}`);
    return json.data;
  };
  const readPerson = (): Person | null => {
    try {
      if (!fs.existsSync(op.person)) return null;
      const raw = fs.readFileSync(op.person, "utf8");
      return JSON.parse(codec.available ? codec.decrypt(raw) : raw) as Person;
    } catch {
      return null;
    }
  };
  offlineBilling = new OfflineCounter({
    cloudOrigin: cloudHome, stationToken: token, ensureEngine, engine,
    cloudPerson: async () => {
      const [cookie] = await session.defaultSession.cookies.get({ url: cloudHome, name: SESSION_COOKIE });
      if (!cookie?.value) return null;
      const res = await net.fetch(`${cloudHome}/api/auth/me`, { headers: { cookie: `${SESSION_COOKIE}=${cookie.value}` } }).catch(() => null);
      if (!res?.ok) return null;
      const body = (await res.json()) as { data?: { user?: { id?: string; name?: string } } };
      return body.data?.user?.id ? { userId: body.data.user.id, name: body.data.user.name ?? "Staff" } : null;
    },
    loadPerson: readPerson,
    savePerson: (p) => {
      const raw = JSON.stringify(p);
      fs.writeFileSync(op.person, codec.available ? codec.encrypt(raw) : raw);
    },
    writeState: (st) => fs.writeFileSync(op.state, JSON.stringify(st)),
    switchToLocal: async (engineOrigin, sess) => {
      await session.defaultSession.cookies.set({ url: engineOrigin, name: SESSION_COOKIE, value: sess.token, httpOnly: true, sameSite: "lax", expirationDate: Date.parse(sess.expiresAt) / 1000 });
      origin = engineOrigin; // the window guards now allow the engine (and nothing else)
      offlinePrintAgent = new PrintAgent(printAgentDeps(agentCaller(() => offlineEngine?.origin ?? null, engineToken)), { recoverOnStart: false });
      offlinePrintAgent.start();
      if (mainWindow && !mainWindow.isDestroyed()) await mainWindow.loadURL(`${engineOrigin}/pos`).catch(() => undefined);
    },
    switchToCloud: async () => {
      void offlinePrintAgent?.stop();
      offlinePrintAgent = null;
      origin = cloudHome;
      if (mainWindow && !mainWindow.isDestroyed()) await mainWindow.loadURL(cloudStartUrl(cloudHome)).catch(() => undefined);
    },
    notify: (message) => {
      log.info(`Offline billing: ${message}`);
      if (Notification.isSupported()) new Notification({ title: "RESTORA", body: message }).show();
    },
    log,
  });
  const tick = () => void offlineBilling?.tick().catch((e) => log.warn(`Offline billing check failed: ${(e as Error).message}`));
  setTimeout(() => {
    void offlineBilling?.refreshWhileOnline(true).catch((e) => log.warn(`Offline billing setup: ${(e as Error).message}`));
    setInterval(tick, HEALTH_INTERVAL_MS);
    setInterval(() => { if (!offlineBilling?.isOffline) void offlineBilling?.reportStatus(); }, STATUS_INTERVAL_MS);
  }, 20_000);
}

// ---------------- updates ----------------
// desktop/main/updater.ts: the website says which version is current; installing is always the Owner's choice.

let availableUpdate: LatestRelease | null = null;
let updateTimer: NodeJS.Timeout | null = null;
let updating = false;
let notifiedVersion = "";
let pendingInstaller: string | null = null;
const updatesDir = () => path.join(paths.root, "updates");
const updateSource = () => updateOrigin(config?.updates?.origin ?? (cloud() ? origin : undefined));

function startUpdateChecks() {
  if (updateTimer || !app.isPackaged) return; // a development run is not an installed copy
  cleanOldInstallers(updatesDir());
  const run = () => void checkForUpdates(false);
  updateTimer = setTimeout(function tick() {
    run();
    updateTimer = setTimeout(tick, CHECK_INTERVAL_MS);
  }, FIRST_CHECK_DELAY_MS);
}

/** Asks the website for the current version. Manual checks always answer; background checks are silent unless newer. */
async function checkForUpdates(manual: boolean): Promise<LatestRelease | null> {
  let latest: LatestRelease | null = null;
  try {
    latest = await fetchLatest(updateSource());
  } catch (e) {
    log.warn(`Update check failed: ${e instanceof Error ? e.message : String(e)}`);
    if (manual) await dialog.showMessageBox({ type: "warning", title: "Check for Updates", message: "RESTORA could not reach the update service.", detail: "Check the internet connection and try again." });
    return null;
  }
  const newer = newerRelease(app.getVersion(), latest);
  const changed = (newer?.version ?? "") !== (availableUpdate?.version ?? "");
  availableUpdate = newer;
  if (changed) {
    buildMenu();
    if (newer) log.info(`Update available: ${newer.version} (running ${app.getVersion()})`);
  }
  if (newer && mainWindow && !mainWindow.isDestroyed() && !cloud()) mainWindow.webContents.send("aharos:updateAvailable", { version: newer.version });
  const popUp = !manual && newer && cloud() && !updating && shouldPrompt(newer.version, config?.updates);
  if (newer && !popUp && notifiedVersion !== newer.version && Notification.isSupported()) {
    notifiedVersion = newer.version;
    const n = new Notification({ title: "RESTORA update available", body: `Version ${newer.version} is ready. The Owner can install it from the RESTORA menu when the restaurant is quiet.` });
    n.on("click", () => void installUpdate());
    n.show();
  }
  // Cloud mode has no in-app banner (the window shows the hosted site), so it asks with a pop-up: once per version,
  // and again a day after "Later". The pop-up is installUpdate()'s own confirmation.
  if (popUp && newer) {
    const r = await installUpdate();
    if (!r.started && r.reason === "Cancelled") {
      config.updates = { ...config.updates, snoozedVersion: newer.version, snoozedUntil: new Date(Date.now() + SNOOZE_MS).toISOString() };
      saveConfig(paths.config, config);
      log.info(`Update ${newer.version}: "Later"; asking again after ${config.updates.snoozedUntil}`);
    }
  }
  if (manual && !newer) await dialog.showMessageBox({ type: "info", title: "Check for Updates", message: "RESTORA is up to date.", detail: `This computer runs ${app.getVersion()}${latest ? `; the latest release is ${latest.version}.` : "."}` });
  if (manual && newer) await installUpdate();
  return newer;
}

/** Owner-confirmed: download, verify, back up (local mode), then quit and let the installer replace RESTORA and reopen it. */
async function installUpdate(): Promise<{ started: boolean; reason?: string }> {
  const update = availableUpdate;
  if (!update) return { started: false, reason: "No update is available" };
  if (updating) return { started: false, reason: "An update is already being installed" };
  if (process.platform !== "win32") {
    await shell.openExternal(`${updateSource()}/download`);
    return { started: false, reason: "Opened the download page" };
  }
  if (offlineBilling && (offlineBilling.isOffline || (await offlineBilling.pendingBills()) > 0)) {
    await dialog.showMessageBox({ type: "info", title: "Update later", message: "This counter still has offline bills to send.", detail: "Install the update once the internet is back and every offline bill has been sent." });
    return { started: false, reason: "Offline bills are still on this counter" };
  }
  if (!cloud()) {
    if (!server || restoring) return { started: false, reason: "RESTORA is still starting" };
    if (!(await signedInOwner())) {
      await dialog.showMessageBox({ type: "info", title: "Owner sign-in required", message: "Only the restaurant Owner can install an update.", detail: "Sign in to RESTORA as the Owner on this computer, then choose Install Update again." });
      return { started: false, reason: "Owner sign-in required" };
    }
  }
  const choice = await dialog.showMessageBox({
    type: "question", buttons: ["Install now", "Later"], defaultId: 1, cancelId: 1, title: "Install RESTORA update",
    message: `Install RESTORA ${update.version}? (this computer runs ${app.getVersion()})`,
    detail: `Do this when the restaurant is quiet: settle open bills first. RESTORA will ${cloud() ? "" : "take a backup, "}close, install the update and open again by itself, in about two minutes.${update.testBuild ? "\n\nThis release is a labelled test build." : ""}`,
  });
  if (choice.response !== 0) return { started: false, reason: "Cancelled" };
  updating = true;
  try {
    const file = await downloadInstaller(update, updatesDir(), { onProgress: (f) => mainWindow?.setProgressBar(Math.min(1, f)) });
    mainWindow?.setProgressBar(-1);
    log.info(`Update ${update.version}: installer ${path.basename(file)} downloaded and verified (SHA-256 ${update.installer.sha256})`);
    if (!cloud()) {
      const b = await backupLock.run(() => takeBackup("manual"));
      if (!b.ok) throw new Error(`The backup before the update failed, so nothing was installed: ${b.error}`);
    }
    cleanOldInstallers(updatesDir(), path.basename(file));
    // Started from will-quit, after the local server has stopped and the closing backup is done (before-quit).
    pendingInstaller = file;
    log.info(`Update ${update.version}: quitting; the installer starts once RESTORA has closed`);
    app.quit();
    return { started: true };
  } catch (e) {
    updating = false;
    mainWindow?.setProgressBar(-1);
    const message = e instanceof Error ? e.message : String(e);
    log.error(`Update ${update.version} failed: ${message}`);
    dialog.showErrorBox("Update not installed", `${message}\n\nRESTORA keeps running on ${app.getVersion()}; nothing was changed.\nLogs: ${paths.logs}`);
    return { started: false, reason: message };
  }
}

ipcMain.handle("aharos:updateStatus", (e) => {
  fromApp(e);
  return { current: app.getVersion(), available: availableUpdate ? { version: availableUpdate.version, testBuild: availableUpdate.testBuild } : null };
});
ipcMain.handle("aharos:installUpdate", async (e) => {
  fromApp(e);
  return installUpdate();
});

// ---------------- menu & lifecycle ----------------

function buildMenu() {
  const template: MenuItemConstructorOptions[] = [
    {
      label: "RESTORA",
      submenu: [
        { label: "About RESTORA", click: () => void dialog.showMessageBox({ type: "info", title: "About RESTORA", message: `RESTORA ${app.getVersion()}`, detail: "The Operating System for Restaurants" }) },
        availableUpdate
          ? { label: `Install Update (${availableUpdate.version})…`, click: () => void installUpdate() }
          : { label: "Check for Updates…", enabled: app.isPackaged, click: () => void checkForUpdates(true) },
        { type: "separator" },
        { label: "Restaurant Mode…", click: () => void runModeChoice(false).catch(() => undefined) },
        ...(cloud() ? ([{ label: "Printing Status…", click: () => void showPrintingStatus() }] as MenuItemConstructorOptions[]) : []),
        { type: "separator" },
        ...(cloud() ? [] : ([
        { label: "Back Up Now", click: () => void backupNow() },
        { label: "Backup Status…", click: () => void showBackupStatus() },
        { label: "Restore from Backup…", click: () => void restoreFromBackup() },
        { label: "Open Backups Folder", click: () => void shell.openPath(paths.backups) },
        {
          label: "Backup Settings (Owner)",
          submenu: [
            { label: "Choose Backup Drive Folder…", click: () => void chooseSecondaryFolder() },
            { label: "Stop Copying to the Backup Drive", enabled: Boolean(config?.backup?.secondaryDir), click: () => void stopUsingSecondaryFolder() },
            { type: "separator" },
            ...INTERVAL_CHOICES.map((h): MenuItemConstructorOptions => ({
              label: `Automatic Backup Every ${h} Hours`, type: "radio", checked: intervalHours(config?.backup?.intervalHours) === h,
              click: () => void setBackupInterval(h),
            })),
          ],
        },
        ] as MenuItemConstructorOptions[])),
        { label: "Open Logs Folder", click: () => void shell.openPath(paths.logs) },
        // A locked-out owner: recovery codes, or a request that RESTORA support authorizes (the server verifies it).
        // Cloud mode: recovery is the hosted site's own /recover page, reached from its sign-in screen.
        ...(cloud() ? [] : ([{ label: "Owner Account Recovery…", click: () => void openOwnerRecovery() }] as MenuItemConstructorOptions[])),
        { type: "separator" },
        // macOS application-menu conventions (⌘H, ⌥⌘H); ⌘Q comes with the quit role.
        ...(isMac ? ([{ role: "hide", label: "Hide RESTORA" }, { role: "hideOthers" }, { role: "unhide" }, { type: "separator" }] as MenuItemConstructorOptions[]) : []),
        { role: "quit", label: "Quit RESTORA" },
      ],
    },
    { role: "editMenu" },
    {
      label: "View",
      submenu: [
        { role: "reload" },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
        ...(app.isPackaged ? [] : ([{ role: "toggleDevTools" }] as MenuItemConstructorOptions[])),
      ],
    },
    ...(isMac ? ([{ role: "windowMenu" }] as MenuItemConstructorOptions[]) : []),
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// Closing the last window quits on every platform, macOS included: the local
// server and database must not keep running in the background with no window.
app.on("window-all-closed", () => app.quit());
// macOS: clicking the Dock icon brings the existing window back.
app.on("activate", () => {
  const w = mainWindow ?? splash;
  if (w && !w.isDestroyed()) {
    if (w.isMinimized()) w.restore();
    w.show();
  }
});
app.on("will-quit", () => {
  void offlinePrintAgent?.stop();
  void offlineEngine?.stop().catch(() => undefined);
  if (!pendingInstaller) return;
  const file = pendingInstaller;
  pendingInstaller = null;
  try {
    spawn(file, [...INSTALLER_ARGS], { detached: true, stdio: "ignore" }).unref();
    log?.info(`Installer ${path.basename(file)} started`);
  } catch (e) {
    log?.error(`The installer could not be started: ${e instanceof Error ? e.message : String(e)}`);
  }
});
app.on("before-quit", (e) => {
  if (quitting || !server) return;
  e.preventDefault();
  quitting = true;
  scheduler?.stop();
  log?.info("Shutting down");
  void (printAgent?.stop() ?? Promise.resolve())
    .then(() => server?.stop())
    .then(() => backupOnQuit())
    .finally(() => app.quit());
});
