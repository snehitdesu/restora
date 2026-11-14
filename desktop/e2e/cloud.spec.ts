/**
 * V6 increment 16: Desktop Cloud Mode, the shell half (docs/v6/DESKTOP_CLOUD_ACCEPTANCE.md). Drives the real Electron
 * app (unpacked build) against a small stand-in for the hosted site on loopback, so it proves what the SHELL does:
 *
 *   CLOUD-01 (DC-01, DC-02) a brand-new install offers local / cloud with the data-ownership text; choosing cloud
 *            creates no database, no backups and no print spool, and the window opens the hosted sign-in page
 *   CLOUD-02 (DC-07) the remote page gets no preload bridge, and navigation off the hosted origin is refused
 *   CLOUD-03 (DC-09) the hosted site going away shows the offline page (not a blank window, not local data); it comes
 *            back by itself when the site answers again
 *   CLOUD-04 (DC-10) a restart stays in cloud mode and still creates nothing locally
 *
 * Identity, permissions and data parity with a browser (DC-03..DC-06, DC-08) need the real hosted application and are
 * not covered here. Plain http to loopback is accepted only because this build is unpackaged; a packaged build (the
 * AHAROS_DESKTOP_EXE run) requires https, so the spec is skipped there.
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";

test.skip(Boolean(process.env.AHAROS_DESKTOP_EXE), "Cloud mode to a loopback http stub needs the unpacked build");

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "aharos cloud e2e-"));
let server: http.Server;
let port = 0;
let up = true;

function startStub(listenPort = 0): Promise<void> {
  server = http.createServer((req, res) => {
    if (!up) {
      req.socket.destroy();
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><title>Stub cloud</title><h1>Stub cloud sign-in</h1><p id="path">${(req.url ?? "").replace(/[<>&]/g, "")}</p><a id="away" href="https://example.com/">away</a>`);
  });
  return new Promise((r) => server.listen(listenPort, "127.0.0.1", () => {
    port = (server.address() as AddressInfo).port;
    r();
  }));
}

async function launch(): Promise<ElectronApplication> {
  const env = { ...process.env, AHAROS_DATA_DIR: DATA_DIR } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  running = await electron.launch({ args: [path.join("build", "desktop", "app")], env });
  return running;
}
async function windowWhere(app: ElectronApplication, pred: (url: string) => boolean, timeout = 60_000): Promise<Page> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    for (const w of app.windows()) if (!w.isClosed() && pred(w.url())) return w;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`No window matched within ${timeout} ms; open: ${app.windows().map((w) => w.url()).join(", ")}`);
}
let running: ElectronApplication | null = null;
const localArtifacts = () => ["data", "backups", "print-spool"].filter((d) => fs.existsSync(path.join(DATA_DIR, d)) && fs.readdirSync(path.join(DATA_DIR, d)).length > 0);

test.beforeAll(async () => {
  await startStub();
});
test.afterAll(async () => {
  await running?.close().catch(() => undefined); // a failed test can leave the app open, which locks its data folder
  server?.close();
  if (!process.env.AHAROS_KEEP_E2E_DATA) fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

test.describe.serial("Desktop Cloud Mode (increment 16)", () => {
  let app: ElectronApplication;

  test("CLOUD-01 first run: choose cloud; nothing is created locally; the hosted sign-in opens", async () => {
    app = await launch();
    const mode = await windowWhere(app, (u) => u.endsWith("/static/mode.html"));
    await expect(mode.getByText(/stored on this computer and works without internet/)).toBeVisible();
    await expect(mode.getByText(/Nothing is stored here/)).toBeVisible();
    await mode.getByRole("button", { name: /Connect to a RESTORA cloud restaurant/ }).click();
    await mode.getByLabel("Cloud restaurant address").fill("https://user:pw@example.com/");
    await mode.getByRole("button", { name: "Connect", exact: true }).click();
    await expect(mode.getByRole("alert")).toContainText(/user name or password/);
    await mode.getByLabel("Cloud restaurant address").fill(`http://localhost:${port}`);
    await mode.getByRole("button", { name: "Connect", exact: true }).click();

    const main = await windowWhere(app, (u) => u.startsWith(`http://localhost:${port}/`));
    await expect(main.getByRole("heading", { name: "Stub cloud sign-in" })).toBeVisible();
    expect(new URL(main.url()).pathname).toBe("/login");
    const config = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "config.json"), "utf8"));
    expect(config).toMatchObject({ mode: "cloud", cloudOrigin: `http://localhost:${port}` });
    expect(fs.existsSync(path.join(DATA_DIR, "data", "aharos.db"))).toBe(false);
    expect(localArtifacts()).toEqual([]);
  });

  test("CLOUD-02 the remote page has no preload bridge and cannot leave the hosted origin", async () => {
    const main = await windowWhere(app, (u) => u.startsWith(`http://localhost:${port}/`));
    expect(await main.evaluate(() => Object.keys(window).filter((k) => k.toLowerCase().startsWith("aharos")))).toEqual([]);
    await main.click("#away", { noWaitAfter: true }); // the shell blocks the navigation, so none ever finishes
    await main.waitForTimeout(1500);
    expect(main.url().startsWith(`http://localhost:${port}/`)).toBe(true);
  });

  test("CLOUD-03 the site going away shows the offline page; it comes back on its own", async () => {
    const main = await windowWhere(app, (u) => u.startsWith(`http://localhost:${port}/`));
    up = false;
    await main.reload().catch(() => undefined);
    const offline = await windowWhere(app, (u) => u.endsWith("/static/offline.html"), 30_000);
    await expect(offline.getByText("No connection to RESTORA cloud.")).toBeVisible();
    up = true;
    await windowWhere(app, (u) => u.startsWith(`http://localhost:${port}/login`), 30_000);
    expect(localArtifacts()).toEqual([]);
  });

  test("CLOUD-04 a restart stays in cloud mode and still stores nothing", async () => {
    await app.close();
    app = await launch();
    const main = await windowWhere(app, (u) => u.startsWith(`http://localhost:${port}/login`));
    await expect(main.getByRole("heading", { name: "Stub cloud sign-in" })).toBeVisible();
    expect(app.windows().some((w) => w.url().endsWith("/static/mode.html") || w.url().endsWith("/static/setup.html"))).toBe(false);
    expect(fs.existsSync(path.join(DATA_DIR, "data", "aharos.db"))).toBe(false);
    await app.close();
  });
});
