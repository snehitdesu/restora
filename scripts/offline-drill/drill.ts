/**
 * Offline-billing drill (rc.10): the real OfflineCounter controller, driven through an outage against the PACKAGED
 * server code (build/desktop/server, from `node desktop/scripts/build.mjs`) on scratch data. Never touches RESTORA's
 * live data or the hosted restaurant.
 *
 *   stand-in cloud  : packaged server on its own scratch database, PRINT_STATIONS_ENABLED=1 (counters' token accepted)
 *   counter engine  : packaged server on a second scratch database, AHAROS_OFFLINE_COUNTER=1, the desktop token
 *
 * Scenario: online (snapshot imported into the engine) -> the cloud goes away (3 failed checks = offline, session for
 * the signed-in person) -> bills are taken on the engine (2 paid, 1 cancelled) -> the cloud returns -> the bills are
 * sent; the answer to one paid bill is LOST after the cloud applied it (a cut connection) -> resent: the cloud answers
 * ALREADY -> exactly one order, one invoice and one payment per bill; invoice numbers CT1/.../00001-2; the counter
 * reports 0 pending. Run from the repo root:  npx tsx scripts/offline-drill/drill.ts
 */
import { execFileSync, spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { FAILURES_TO_GO_OFFLINE, OfflineCounter, SUCCESSES_TO_GO_ONLINE } from "../../desktop/main/offlineCounter";

const ROOT = process.cwd();
const SERVER = path.join(ROOT, "build", "desktop", "server");
const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), "restora-offline-drill-"));
const url = (f: string) => `file:${f.replace(/\\/g, "/")}`;
const cloudDb = path.join(SCRATCH, "cloud.db");
const engineDb = path.join(SCRATCH, "engine.db");
const stateFile = path.join(SCRATCH, "offline-state.json");
const results: Array<{ name: string; ok: boolean; detail?: string }> = [];
const check = (name: string, ok: boolean, detail?: string) => { results.push({ name, ok, detail }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || !detail ? "" : `  (${detail})`}`); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const children: ChildProcess[] = [];
setTimeout(() => { console.log("FAIL  the drill took longer than 8 minutes; stopping"); for (const c of children) c.kill(); process.exit(2); }, 8 * 60_000).unref();

const freePort = () => new Promise<number>((res) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = (s.address() as net.AddressInfo).port; s.close(() => res(p)); }); });
const engineLib = path.join(SERVER, "node_modules", ".prisma", "client", "query_engine-windows.dll.node");
const baseEnv = (db: string): Record<string, string> => ({
  PATH: process.env.PATH ?? "", SystemRoot: process.env.SystemRoot ?? "", TEMP: process.env.TEMP ?? "", TMP: process.env.TMP ?? "",
  NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1", DATABASE_URL: url(db), AUTH_SECRET: "drill-only-secret-" + "x".repeat(32),
  RATE_LIMIT_STORE: "memory", AHAROS_DESKTOP: "1", AHAROS_INSTALL_ID: "drill", AHAROS_SECURE_STORAGE: "0", EXPORT_DIR: path.join(SCRATCH, "exports"),
  ...(fs.existsSync(engineLib) ? { PRISMA_QUERY_ENGINE_LIBRARY: engineLib } : {}),
});

function runScript(script: string, db: string, args: string[] = [], extra: Record<string, string> = {}): string {
  const out = execFileSync(process.execPath, ["--import", "tsx", path.join(ROOT, "scripts", "offline-drill", script), ...args], { cwd: ROOT, env: { ...baseEnv(db), ...extra, NODE_ENV: "test" }, encoding: "utf8", timeout: 180_000 });
  return out;
}
const tag = (out: string, t: string) => JSON.parse(out.split("\n").find((l) => l.startsWith(t + " "))!.slice(t.length + 1));

function startServer(name: string, port: number, env: Record<string, string>): ChildProcess {
  const options: SpawnOptions = { cwd: SERVER, env: { ...env, PORT: String(port), HOSTNAME: "127.0.0.1" } as unknown as NodeJS.ProcessEnv, stdio: ["ignore", "pipe", "pipe"] };
  const c = spawn(process.execPath, ["server.js"], options);
  const log = fs.createWriteStream(path.join(SCRATCH, `${name}.log`), { flags: "a" });
  c.stdout?.pipe(log); c.stderr?.pipe(log);
  children.push(c);
  return c;
}
async function waitUp(origin: string, ms = 120_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { if ((await fetch(`${origin}/api/health/live`, { signal: AbortSignal.timeout(3_000) })).status < 500) return; } catch { /* not yet */ }
    await sleep(500);
  }
  throw new Error(`${origin} did not come up`);
}
async function stop(c: ChildProcess) {
  if (c.exitCode !== null || c.signalCode !== null) return; // already gone (a killed child has a signalCode, not an exitCode)
  const gone = new Promise((r) => c.once("exit", r));
  c.kill();
  await Promise.race([gone, sleep(10_000)]);
}

async function main() {
  if (!fs.existsSync(path.join(SERVER, "server.js"))) throw new Error("Run `node desktop/scripts/build.mjs` first (build/desktop/server is missing).");
  const prismaCli = path.join(ROOT, "node_modules", "prisma", "build", "index.js");
  for (const db of [cloudDb, engineDb]) execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], { cwd: ROOT, env: { ...process.env, DATABASE_URL: url(db) }, stdio: "pipe" });
  const seed = tag(runScript("seed-cloud.ts", cloudDb), "SEED") as { orgId: string; ashaId: string; token: string };
  console.log(`scratch: ${SCRATCH}`);

  const [cloudPort, enginePort] = [await freePort(), await freePort()];
  const cloudOrigin = `http://127.0.0.1:${cloudPort}`, engineOrigin = `http://127.0.0.1:${enginePort}`;
  const engineToken = randomBytes(32).toString("hex");
  const cloudEnv = { ...baseEnv(cloudDb), PRINT_STATIONS_ENABLED: "1", AHAROS_PRINT_AGENT_TOKEN: randomBytes(32).toString("hex") };
  const engineEnv = { ...baseEnv(engineDb), AHAROS_OFFLINE_COUNTER: "1", AHAROS_PRINT_AGENT_TOKEN: engineToken, AHAROS_OFFLINE_STATE_FILE: stateFile };
  let cloud = startServer("cloud", cloudPort, cloudEnv);
  startServer("engine", enginePort, engineEnv);
  await Promise.all([waitUp(cloudOrigin), waitUp(engineOrigin)]);
  check("both packaged servers start (cloud stand-in and counter engine)", true);

  // The drill's network: the real fetch, except that one offline bill's ANSWER can be lost after the cloud applied it.
  let loseAnswerOnPost = 0, posts = 0;
  const lossyFetch = (async (u: string | URL, init?: RequestInit) => {
    const res = await fetch(u, init);
    if (String(u).endsWith("/api/desktop/offline-orders") && init?.method === "POST") {
      posts++;
      if (posts === loseAnswerOnPost) { await res.arrayBuffer(); throw new TypeError("connection reset (the answer was lost)"); }
    }
    return res;
  }) as unknown as typeof fetch;

  const notices: string[] = [];
  let where = "cloud" as "cloud" | "local"; // changed by the controller's callbacks (TypeScript cannot see that)
  const engine = async (body: Record<string, unknown>) => {
    const r = await fetch(`${engineOrigin}/api/desktop/offline-engine`, { method: "POST", headers: { authorization: `Bearer ${engineToken}`, "content-type": "application/json" }, body: JSON.stringify(body) });
    const j = (await r.json()) as { ok?: boolean; data?: unknown; error?: { message?: string } };
    if (!r.ok || !j.ok) throw new Error(`engine ${r.status}: ${j.error?.message ?? ""}`);
    return j.data;
  };
  const person = { userId: seed.ashaId, name: "Asha" };
  const counter = new OfflineCounter({
    cloudOrigin, stationToken: seed.token, fetchImpl: lossyFetch,
    ensureEngine: async () => engineOrigin, engine,
    cloudPerson: async () => person, loadPerson: () => person, savePerson: () => undefined,
    writeState: (s) => fs.writeFileSync(stateFile, JSON.stringify(s)),
    switchToLocal: async (_o, s) => { where = "local"; if (!s.token) throw new Error("no session"); },
    switchToCloud: async () => { where = "cloud"; },
    notify: (m) => { notices.push(m); },
    log: { info: () => undefined, warn: () => undefined, error: (m) => console.log("  [error] " + m) },
  });

  // 1. online: the snapshot goes cloud -> engine
  await counter.refreshWhileOnline(true);
  check("online: the counter fetched the cloud's snapshot and imported it into its engine", counter.isEnabled);

  // 2. the cloud goes away
  await stop(cloud);
  for (let i = 0; i < FAILURES_TO_GO_OFFLINE; i++) await counter.tick();
  check("3 failed checks: the counter switched to offline billing as the signed-in person", counter.isOffline && where === "local" && notices.at(-1)?.includes("Asha") === true, notices.at(-1));
  const state = JSON.parse(fs.readFileSync(stateFile, "utf8")) as { offlineSince: string; billUntil: string };
  check("the offline window ends at a business-day start in the future", Date.parse(state.billUntil) > Date.now(), state.billUntil);

  // 3. bills on the counter's engine database
  const bills = tag(runScript("bill-offline.ts", engineDb, [seed.ashaId, "2", "1"], { AHAROS_OFFLINE_COUNTER: "1", AHAROS_OFFLINE_STATE_FILE: stateFile }), "BILLS") as Array<{ id: string; invoiceNo: string | null; status: string }>;
  const paid = bills.filter((b) => b.status === "PAID");
  check("offline: two paid bills got the counter's own gap-free numbers", paid.length === 2 && /^CT1\/\d{4}\/00001$/.test(paid[0].invoiceNo ?? "") && /^CT1\/\d{4}\/00002$/.test(paid[1].invoiceNo ?? ""), paid.map((p) => p.invoiceNo).join(", "));
  check("offline: the counter reports the bills it holds", ((await engine({ action: "pending" })) as { pending: number }).pending === 3);

  // 4. the cloud returns; the answer to the 2nd offline-orders request is lost
  cloud = startServer("cloud2", cloudPort, cloudEnv);
  await waitUp(cloudOrigin);
  loseAnswerOnPost = 2;
  for (let i = 0; i < SUCCESSES_TO_GO_ONLINE; i++) await counter.tick();
  check("a lost answer: the counter keeps offline billing a little longer (nothing marked sent that was not)", counter.isOffline && where === "local");
  for (let i = 0; i < SUCCESSES_TO_GO_ONLINE + 1 && counter.isOffline; i++) await counter.tick();
  check("then every bill is sent and the window goes back to the cloud", !counter.isOffline && where === "cloud", notices.at(-1));
  check("the counter holds nothing more", ((await engine({ action: "pending" })) as { pending: number }).pending === 0);

  // 5. what the cloud now holds
  const held = tag(runScript("check-cloud.ts", cloudDb), "CLOUD") as { orders: Array<{ ref: string; status: string; invoiceNo: string | null; payments: number }>; invoices: Array<{ number: string }>; receipts: number; station: { offlinePending: number; offlineSince: string | null; offlineLastSyncAt: string | null } };
  check("the cloud has exactly 3 orders, one per bill (none twice)", held.orders.length === 3 && new Set(held.orders.map((o) => o.ref)).size === 3, JSON.stringify(held.orders.map((o) => o.ref)));
  check("2 paid + 1 cancelled, with the same invoice numbers the counter printed", held.orders.filter((o) => o.status === "PAID").map((o) => o.invoiceNo).sort().join() === paid.map((p) => p.invoiceNo).sort().join() && held.orders.filter((o) => o.status === "CANCELLED").length === 1);
  check("one invoice and one payment per paid bill", held.invoices.length === 2 && held.orders.filter((o) => o.status === "PAID").every((o) => o.payments === 1));
  check("one receipt per bill (the lost answer was recognised as ALREADY)", held.receipts === 3, String(held.receipts));
  check("the counter reported 0 pending and online to the cloud (the day close can proceed)", held.station.offlinePending === 0 && held.station.offlineSince === null && held.station.offlineLastSyncAt !== null);

  for (const c of children) await stop(c);
}

main()
  .catch((e) => { check("the drill ran to the end", false, e instanceof Error ? e.message : String(e)); })
  .finally(async () => {
    for (const c of children) await stop(c).catch(() => undefined);
    const failed = results.filter((r) => !r.ok);
    console.log(`\n${results.length - failed.length}/${results.length} drill checks passed`);
    if (failed.length) console.log(`logs and scratch data kept in ${SCRATCH}`);
    else fs.rmSync(SCRATCH, { recursive: true, force: true });
    process.exit(failed.length ? 1 : 0);
  });
