/**
 * V6 increment 16: an interrupted Local/Cloud choice is asked again, never silently local
 * (desktop/main/cloudMode.ts needsModeChoice). config.json is written before the mode page opens, so a first run that
 * is closed or killed on that page leaves a config without a mode and no database; the next start must show the mode
 * page again. Once a mode is chosen and the local database exists, the mode page is never shown at start-up.
 *
 * Runs on its own fresh, isolated data directory, against the unpacked build (`npm run desktop:build`) or, with
 * AHAROS_DESKTOP_EXE, the packaged Aharos.exe. Only the app this spec launched is ever closed or killed.
 *
 *   npm run desktop:build && npm run desktop:e2e -- mode-choice
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import { execFileSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const EXE = process.env.AHAROS_DESKTOP_EXE ? path.resolve(process.env.AHAROS_DESKTOP_EXE) : undefined;
// Created in beforeAll, not here: Playwright's runner process also loads this file (to list the tests) and would
// otherwise leave an unused empty folder behind on every run.
const DATA_DIR = path.join(os.tmpdir(), `aharos mode choice e2e-${process.pid}-${Date.now().toString(36)}`);
const CONFIG = path.join(DATA_DIR, "config.json");
const DB = path.join(DATA_DIR, "data", "aharos.db");

let running: ElectronApplication | null = null;

async function launch(): Promise<ElectronApplication> {
  const env = { ...process.env, AHAROS_DATA_DIR: DATA_DIR } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  running = EXE ? await electron.launch({ executablePath: EXE, env }) : await electron.launch({ args: [path.join("build", "desktop", "app")], env });
  return running;
}
async function windowWhere(app: ElectronApplication, pred: (url: string) => boolean, timeout = 120_000): Promise<Page> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    for (const w of app.windows()) if (!w.isClosed() && pred(w.url())) return w;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`No window matched within ${timeout} ms; open: ${app.windows().map((w) => w.url()).join(", ")}`);
}
const isMode = (u: string) => u.endsWith("/static/mode.html");
const isSetup = (u: string) => u.endsWith("/static/setup.html");
const savedMode = () => (JSON.parse(fs.readFileSync(CONFIG, "utf8")) as { mode?: string }).mode;
const mainLog = () => fs.readFileSync(path.join(DATA_DIR, "logs", "main.log"), "utf8");

type Exit = { code: number | null; signal: NodeJS.Signals | null };
/** The OS process's own exit (code and signal), from Node's ChildProcess, not from Playwright. */
function processExit(proc: ChildProcess): Promise<Exit> {
  if (proc.exitCode !== null || proc.signalCode !== null) return Promise.resolve({ code: proc.exitCode, signal: proc.signalCode });
  return new Promise((resolve) => proc.once("exit", (code, signal) => resolve({ code, signal })));
}

/**
 * Hard-kill the app this spec launched, like a power cut or Task Manager's "End task". On Windows a plain SIGKILL ends
 * only Electron's main process; its renderer/GPU children live on and keep Playwright's connection open, so the whole
 * tree under this PID is ended (as desktop/scripts/verify-package.ts killTree does). Nothing outside that tree is touched.
 */
function killLaunchedTree(proc: ChildProcess) {
  if (!proc.pid) throw new Error("the launched app has no PID");
  if (process.platform === "win32") execFileSync("taskkill", ["/PID", String(proc.pid), "/T", "/F"], { stdio: "ignore" });
  else proc.kill("SIGKILL");
}

/**
 * Close a window the way its close button does (the main process sees "close" then "closed"), then wait for the app to
 * exit. The child process is taken BEFORE the close: once the app has exited Playwright disposes the
 * ElectronApplication, and app.process() then throws ("Cannot read properties of undefined (reading '_object')").
 */
async function closeWindowAndExit(app: ElectronApplication, pageFile: string): Promise<Exit> {
  const proc = app.process();
  const exited = processExit(proc);
  const closed = app.waitForEvent("close");
  // The close is queued so this evaluate's reply is sent before the app starts exiting.
  const found = await app.evaluate(({ BrowserWindow }, file) => {
    const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().endsWith(`/static/${file}`));
    if (w) setImmediate(() => w.close());
    return Boolean(w);
  }, pageFile);
  expect(found, `a ${pageFile} window was open`).toBe(true);
  const result = await exited;
  await closed;
  running = null;
  return result;
}

test.describe.configure({ mode: "serial" });

test.beforeAll(() => {
  fs.mkdirSync(DATA_DIR); // not recursive: fails if the folder already exists, so every run starts from nothing
});

test.afterAll(async () => {
  await running?.close().catch(() => undefined); // a failed test can leave the app open, which locks its data folder
  if (!process.env.AHAROS_KEEP_E2E_DATA) fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

test("closing the mode page on a brand-new install: the next start asks again", async () => {
  const app = await launch();
  await windowWhere(app, isMode);
  // config.json is written before the question; nothing else is created yet.
  expect(fs.existsSync(CONFIG)).toBe(true);
  expect(savedMode()).toBeUndefined();
  expect(await closeWindowAndExit(app, "mode.html")).toEqual({ code: 0, signal: null });
  expect(mainLog()).toContain("Mode choice closed before completion; exiting");
  expect(savedMode()).toBeUndefined();
  expect(fs.existsSync(DB)).toBe(false);

  const again = await launch();
  await windowWhere(again, isMode);
  expect(again.windows().some((w) => isSetup(w.url()))).toBe(false);
  expect(fs.existsSync(DB)).toBe(false);
  // This time the start is interrupted (power cut, crash, task manager): only the app this spec launched is killed.
  const proc = again.process(); // taken while the app is alive (see closeWindowAndExit)
  const exited = processExit(proc);
  const closed = again.waitForEvent("close");
  killLaunchedTree(proc);
  expect((await exited).code).not.toBe(0); // ended by the kill, not a clean exit
  await closed;
  running = null;
  expect(savedMode()).toBeUndefined();
  expect(fs.existsSync(DB)).toBe(false);
});

test("after an interrupted choice: the mode page is shown again; choosing local creates the database and opens setup", async () => {
  const app = await launch();
  const modePage = await windowWhere(app, isMode);
  expect(fs.existsSync(DB)).toBe(false);
  await modePage.getByRole("button", { name: /Local restaurant on this computer/ }).click();
  await windowWhere(app, isSetup);
  expect(savedMode()).toBe("local");
  expect(fs.existsSync(DB)).toBe(true);
  await expect.poll(mainLog).toContain("Setup wizard loaded (setup.html, bridge ready)");
  await closeWindowAndExit(app, "setup.html");
});

test("a chosen mode with a restaurant database is never asked again at start-up", async () => {
  const app = await launch();
  await windowWhere(app, isSetup); // the database exists but is not set up yet: straight to the setup wizard
  expect(app.windows().some((w) => isMode(w.url()))).toBe(false);
  expect(savedMode()).toBe("local");
  await closeWindowAndExit(app, "setup.html");
});
