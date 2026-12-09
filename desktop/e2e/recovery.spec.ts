/**
 * Owner password recovery in the REAL desktop app (Electron main process, production standalone server, SQLite),
 * on synthetic data in a fresh isolated data directory (AHAROS_DATA_DIR):
 *
 *   setup → the owner signs in → loses the password (that session stays open on the "lost" device) → Forgot
 *   password says truthfully that email is not set up and offers the other ways → Recover with RESTORA support:
 *   request code → a made-up authorization is refused → the support tool signs the request → authorization code +
 *   new password → the lost session is dead, the old password fails, the new one works → same restaurant, same
 *   single owner, no second setup → the same authorization never works twice → the earlier recovery codes are
 *   gone → restart: still the sign-in screen.
 *
 * WHICH KEY SIGNS. The shipped build trusts only RESTORA support's public key, and its private key must never be
 * near a test. So this suite never uses it:
 *   1. it creates a THROWAWAY Ed25519 pair with the real support tool (scripts/owner-recovery/keygen.mjs), in a
 *      temp folder outside the repository;
 *   2. it copies the unpacked build (build/desktop) into that temp folder and, in the COPY only, replaces the
 *      compiled-in support public key with the throwaway one. Nothing else differs: the same main process, the
 *      same server code, the same verification path. The repository's build is checked to be byte-for-byte
 *      unchanged afterwards;
 *   3. it signs with the real support tool (authorize.mjs) and the throwaway private key;
 *   4. it then proves the UNMODIFIED build refuses an authorization signed by that throwaway key, so the only
 *      thing that made step 3 work was the swapped trust anchor;
 *   5. afterwards the temp folder (key pair, ledger, patched copy, data directories) is deleted and that is checked.
 *
 * There is deliberately no switch, environment variable or file that makes a build trust another key
 * (docs/password-recovery.md); this suite adds none. A packaged build (AHAROS_DESKTOP_EXE) cannot be given a
 * test key and is therefore not covered here: the suite skips.
 *
 *   npm run desktop:build && npm run desktop:e2e -- recovery
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const PACKAGED = Boolean(process.env.AHAROS_DESKTOP_EXE);
const REAL_BUILD = path.resolve("build", "desktop");
const VERSION = (JSON.parse(fs.readFileSync("package.json", "utf8")) as { version: string }).version;
const OWNER = { name: "Synthetic Owner", email: "owner@synthetic-recovery.example", forgotten: "Forgotten#Pass11", fresh: "Tandoor!Night77" };
const RESTAURANT = "Synthetic Recovery Cafe";

// Everything this suite creates lives under one temp folder, outside the repository.
let SCRATCH = "";
let TEST_BUILD = "";
let TEST_KEY = "";
let DATA_DIR = "";
let patchedFiles: string[] = [];
let realBuildDigest = "";

type PublicKey = { id: string; publicKey: string };
/** The support public key(s) compiled into the build: read from the source the build was made from. */
function shippedKeys(): PublicKey[] {
  const src = fs.readFileSync(path.join("src", "server", "auth", "ownerRecoveryKey.ts"), "utf8");
  return [...src.matchAll(/\{\s*id:\s*"([0-9a-f]{8})",\s*publicKey:\s*"([A-Za-z0-9+/=]{44})"\s*\}/g)].map((m) => ({ id: m[1], publicKey: m[2] }));
}
function filesUnder(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) filesUnder(p, out);
    else out.push(p);
  }
  return out;
}
/** The compiled server code that carries the trusted key (never node_modules: published packages cannot contain it). */
function filesCarrying(buildDir: string, needle: string): string[] {
  const serverCode = path.join(buildDir, "server", ".next-desktop", "server");
  return filesUnder(serverCode).filter((f) => f.endsWith(".js") && fs.readFileSync(f, "utf8").includes(needle));
}
const digestOf = (files: string[]) => createHash("sha256").update(files.map((f) => createHash("sha256").update(fs.readFileSync(f)).digest("hex")).join("\n")).digest("hex");

async function launch(buildDir: string, dataDir: string): Promise<ElectronApplication> {
  const env = { ...process.env, AHAROS_DATA_DIR: dataDir } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  return electron.launch({ args: [path.join(buildDir, "app")], env });
}
async function windowWhere(app: ElectronApplication, pred: (url: string) => boolean, timeout = 120_000): Promise<Page> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    for (const w of app.windows()) if (!w.isClosed() && pred(w.url())) return w;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`No window matched within ${timeout} ms; open: ${app.windows().map((w) => w.url()).join(", ")}`);
}
const isApp = (u: string) => u.startsWith("http://localhost:");
const goto = (page: Page, p: string) => page.goto(new URL(p, page.url()).href);

/** First-run wizard on an empty data directory: one synthetic restaurant, one owner. Returns the first recovery code. */
async function createRestaurant(app: ElectronApplication, dataDir: string): Promise<{ page: Page; setupCode: string }> {
  expect(await app.evaluate(({ app }) => app.getPath("userData"))).toBe(dataDir);
  // V6 increment 16: a brand-new install first chooses local or cloud.
  const modePage = await windowWhere(app, (u) => u.endsWith("/static/mode.html"));
  await modePage.getByRole("button", { name: /Local restaurant on this computer/ }).click();
  const setup = await windowWhere(app, (u) => u.endsWith("/static/setup.html"));
  await setup.getByRole("button", { name: /Set up a new restaurant/ }).click();
  await setup.getByLabel("Organization name").fill(RESTAURANT);
  await setup.getByLabel("Outlet name").fill("Main");
  await setup.getByLabel("Outlet code").fill("syn01");
  await setup.getByRole("checkbox", { name: /Start with the Coders' Cafe menu/ }).uncheck();
  await setup.getByRole("button", { name: "Continue" }).click();
  await setup.getByLabel("Full name").fill(OWNER.name);
  await setup.getByLabel("Email").fill(OWNER.email);
  await setup.getByLabel("Password", { exact: true }).fill(OWNER.forgotten);
  await setup.getByLabel("Repeat password").fill(OWNER.forgotten);
  await setup.getByRole("button", { name: "Create restaurant" }).click();
  await expect(setup.getByRole("heading", { name: "RESTORA is ready" })).toBeVisible();
  const setupCode = (await setup.getByRole("list", { name: "Recovery codes" }).getByRole("listitem").first().textContent()) ?? "";
  await setup.getByLabel(/I have printed or written down these codes/).check();
  await setup.getByRole("button", { name: "Open RESTORA" }).click();
  const page = await windowWhere(app, isApp);
  // The app opens at sign-in, never at the public website's home page.
  await expect(page).toHaveURL(/\/login/);
  return { page, setupCode };
}
async function signIn(page: Page, password: string) {
  if (await page.getByRole("button", { name: "Continue" }).isVisible()) {
    await page.getByLabel("Email").fill(OWNER.email);
    await page.getByRole("button", { name: "Continue" }).click();
  }
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}
async function requestCodeFor(page: Page): Promise<string> {
  await goto(page, "/recover/support");
  await page.getByLabel("Owner email").fill(OWNER.email);
  await page.getByRole("button", { name: "Get a request code" }).click();
  const requestCode = (await page.getByTestId("recovery-request-code").textContent())!.trim();
  expect(requestCode).toMatch(/^([0-9A-Z]{4}-){6}[0-9A-Z]{2}$/);
  return requestCode;
}
/** RESTORA support's own tool, with the throwaway key. Its ledger is written next to that key (in the temp folder). */
function authorize(requestCode: string): string {
  return execFileSync(process.execPath, [path.join("scripts", "owner-recovery", "authorize.mjs"), "--key", TEST_KEY, "--request", requestCode, "--email", OWNER.email, "--hours", "1", "--ticket", "desktop-e2e-synthetic", "--yes"], { stdio: "pipe" }).toString().trim();
}
async function submitAuthorization(page: Page, authorization: string, password: string) {
  await page.getByLabel(/Authorization code/).fill(authorization);
  await page.getByLabel("New password", { exact: true }).fill(password);
  await page.getByLabel("Repeat new password").fill(password);
  await page.getByRole("button", { name: "Recover account" }).click();
}
type Envelope<T> = { ok: boolean; data: T; error?: { code: string; message: string } };
const getJson = <T,>(page: Page, url: string) => page.evaluate(async (u) => { const r = await fetch(u); return { status: r.status, body: (await r.json().catch(() => null)) as unknown }; }, url) as Promise<{ status: number; body: Envelope<T> | null }>;

test.describe.configure({ mode: "serial" });
test.skip(PACKAGED, "A packaged build trusts only the real support key, which is never used in tests. Run against the unpacked build (npm run desktop:build).");

test.beforeAll(() => {
  if (PACKAGED) return;
  expect(fs.existsSync(path.join(REAL_BUILD, "app", "main.js")), "build/desktop is missing: run npm run desktop:build first").toBe(true);
  const shipped = shippedKeys();
  expect(shipped.length, "the build must trust at least one support key").toBeGreaterThan(0);
  const carriers = filesCarrying(REAL_BUILD, shipped[0].publicKey);
  expect(carriers.length, "the support public key was not found in the built server: rebuild (npm run desktop:build)").toBeGreaterThan(0);
  realBuildDigest = digestOf(carriers);

  SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), "restora recovery e2e-"));
  expect(path.resolve(SCRATCH).startsWith(path.resolve(process.cwd()) + path.sep), "the scratch folder must be outside the repository").toBe(false);
  DATA_DIR = path.join(SCRATCH, "data patched");
  fs.mkdirSync(DATA_DIR);

  // 1. a throwaway key pair, made by the real support tool (it refuses a folder inside a git checkout)
  const keyDir = path.join(SCRATCH, "test-key");
  execFileSync(process.execPath, [path.join("scripts", "owner-recovery", "keygen.mjs"), "--out", keyDir], { stdio: "pipe", env: { ...process.env, RESTORA_RECOVERY_KEY_PASSPHRASE: "" } });
  TEST_KEY = path.join(keyDir, "owner-recovery-private.pem");
  const testKey = JSON.parse(fs.readFileSync(path.join(keyDir, "owner-recovery-public.json"), "utf8")) as PublicKey;
  expect(shipped.some((k) => k.publicKey === testKey.publicKey)).toBe(false);

  // 2. a copy of the build that trusts the throwaway key instead (the copy only)
  TEST_BUILD = path.join(SCRATCH, "build");
  fs.cpSync(REAL_BUILD, TEST_BUILD, { recursive: true });
  for (const f of filesCarrying(TEST_BUILD, shipped[0].publicKey)) {
    let text = fs.readFileSync(f, "utf8");
    text = text.split(shipped[0].publicKey).join(testKey.publicKey).split(`"${shipped[0].id}"`).join(`"${testKey.id}"`);
    // Any further shipped key (a rotation in progress) is made unusable in the copy, so only the throwaway key verifies.
    for (const k of shipped.slice(1)) text = text.split(k.publicKey).join("A".repeat(43) + "=");
    fs.writeFileSync(f, text);
    patchedFiles.push(f);
  }
  expect(patchedFiles.length).toBe(carriers.length);
  expect(filesCarrying(TEST_BUILD, testKey.publicKey).length).toBe(carriers.length);
  expect(filesCarrying(TEST_BUILD, shipped[0].publicKey)).toEqual([]);
});

test.afterAll(() => {
  if (PACKAGED || !SCRATCH) return;
  // The repository's build was never touched.
  expect(digestOf(filesCarrying(REAL_BUILD, shippedKeys()[0].publicKey))).toBe(realBuildDigest);
  // The throwaway private key, its ledger, the patched copy and the synthetic data all go.
  if (!process.env.AHAROS_KEEP_E2E_DATA) {
    fs.rmSync(SCRATCH, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
    expect(fs.existsSync(SCRATCH), `${SCRATCH} must be gone (it held a private key)`).toBe(false);
  } else {
    fs.rmSync(path.join(SCRATCH, "test-key"), { recursive: true, force: true });
    expect(fs.existsSync(TEST_KEY)).toBe(false);
  }
  // No key material was left in the repository by this run.
  expect(fs.existsSync(path.join(process.cwd(), "owner-recovery-private.pem"))).toBe(false);
});

test("a locked-out owner recovers with a support authorization; the restaurant is untouched", async () => {
  const app = await launch(TEST_BUILD, DATA_DIR);
  try {
    const { page, setupCode } = await createRestaurant(app, DATA_DIR);

    // The owner signs in once (first sign-in of a new restaurant lands on onboarding). This session then stays
    // open on a device the owner no longer controls: the browser forgets the cookie, the server does not.
    await signIn(page, OWNER.forgotten);
    await expect(page).not.toHaveURL(/\/login/, { timeout: 60_000 });
    const before = await getJson<{ user: { id: string; email: string; organizationId: string } }>(page, "/api/auth/me");
    expect(before.status).toBe(200);
    const ownerId = before.body!.data.user.id;
    const organizationId = before.body!.data.user.organizationId;
    const lostSession = (await page.context().cookies()).find((c) => c.name === "aharos_session");
    expect(lostSession?.value).toBeTruthy();
    await page.context().clearCookies();
    await goto(page, "/login");

    // Forgot password: the page says what is true on this computer and offers every other way.
    await page.getByRole("link", { name: "Forgot password?" }).click();
    await expect(page).toHaveURL(/\/forgot-password/);
    await expect(page.getByText(/Password reset by email is not set up for this workspace, so no email was sent/)).toBeVisible();
    await expect(page.getByRole("link", { name: "Use a recovery code" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Enter a reset code" })).toBeVisible();
    await page.getByRole("link", { name: "Recover with RESTORA support" }).click();
    await expect(page).toHaveURL(/\/recover\/support/);

    // Step 1: the request code. Nothing about the account changes: the old password and the lost session still work.
    const requestCode = await requestCodeFor(page);
    await page.context().addCookies([lostSession!]);
    expect((await getJson(page, "/api/auth/me")).status).toBe(200);
    await page.context().clearCookies();

    // A made-up authorization is refused.
    await page.getByRole("button", { name: "I have an authorization code" }).click();
    await submitAuthorization(page, requestCode, OWNER.fresh);
    await expect(page.getByText(/do not match an open recovery request/)).toBeVisible();

    // Step 2: support signs the request (the real offline tool, the throwaway key).
    const authorization = authorize(requestCode);

    // A password the policy refuses does not use up the authorization.
    await submitAuthorization(page, authorization, "short");
    await expect(page.getByText(`Password changed for ${OWNER.email}`)).toBeHidden();

    // Step 3: the authorization and a new password.
    await submitAuthorization(page, authorization, OWNER.fresh);
    await expect(page.getByText(`Password changed for ${OWNER.email}`)).toBeVisible();

    // The session left open on the lost device is dead.
    await page.context().addCookies([lostSession!]);
    expect((await getJson(page, "/api/auth/me")).status).toBe(401);
    await page.context().clearCookies();

    // The same authorization never works twice (not even with another new password).
    const replay = await page.evaluate(async (body) => {
      const r = await fetch("/api/auth/recovery/assisted/complete", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      return { status: r.status, text: await r.text() };
    }, { email: OWNER.email, authorization, newPassword: "Biryani$Monsoon88" });
    expect(replay.status).toBe(422);
    expect(replay.text).toContain("do not match an open recovery request");

    // The forgotten password no longer works; the new one does (the replay changed nothing).
    await goto(page, "/login");
    await signIn(page, OWNER.forgotten);
    await expect(page.getByRole("alert").filter({ hasText: /Invalid email or password/ })).toBeVisible();
    await signIn(page, "Biryani$Monsoon88");
    await expect(page.getByRole("alert").filter({ hasText: /Invalid email or password/ })).toBeVisible();
    await signIn(page, OWNER.fresh);
    await expect(page).not.toHaveURL(/\/login/, { timeout: 60_000 });

    // Same restaurant, same single owner account, same outlet: nothing was created or replaced.
    const me = await getJson<{ user: { id: string; email: string; organizationId: string }; access: { roles: string[] } }>(page, "/api/auth/me");
    expect(me.body!.data.user).toMatchObject({ id: ownerId, email: OWNER.email, organizationId });
    expect(me.body!.data.access.roles).toContain("OWNER");
    const staff = await getJson<{ items: Array<{ id: string; email: string }> }>(page, "/api/staff");
    expect(staff.body!.data.items.map((u) => u.email)).toEqual([OWNER.email]);
    const outlets = await getJson<Array<{ code: string; name: string }>>(page, "/api/master/outlets");
    expect(outlets.body!.data.map((o) => o.name)).toEqual(["Main"]);

    // The whole story is in the audit log, without any secret.
    const audit = await getJson<unknown>(page, "/api/audit?take=50");
    const trail = JSON.stringify(audit.body!.data);
    expect(trail).toContain("OWNER_RECOVERY_REQUESTED");
    expect(trail).toContain("OWNER_RECOVERY_FAILED");
    expect(trail).toContain("OWNER_RECOVERY_COMPLETED");
    for (const secret of [OWNER.fresh, OWNER.forgotten, authorization, authorization.replace(/-/g, ""), requestCode.replace(/-/g, ""), lostSession!.value]) expect(trail).not.toContain(secret);

    // The codes from setup were deleted with the recovery (nobody knows who holds them now).
    await page.evaluate(async () => { await fetch("/api/auth/logout", { method: "POST" }); });
    await goto(page, "/recover");
    await page.getByLabel("Owner email").fill(OWNER.email);
    await page.getByLabel("Recovery code").fill(setupCode);
    await page.getByLabel("New password", { exact: true }).fill("Biryani$Monsoon88");
    await page.getByLabel("Repeat new password").fill("Biryani$Monsoon88");
    await page.getByRole("button", { name: "Recover account" }).click();
    await expect(page.getByText(/do not match an owner account, or the code was already used/)).toBeVisible();

    // The desktop menu opens the same page.
    await goto(page, "/login");
    await app.evaluate(({ Menu }) => {
      const item = Menu.getApplicationMenu()?.items.flatMap((m) => m.submenu?.items ?? []).find((i) => i.label.startsWith("Owner Account Recovery"));
      if (!item) throw new Error("menu item missing");
      item.click();
    });
    await expect(page).toHaveURL(/\/recover\/support/);
  } finally {
    await app.close();
  }
});

test("after a restart the existing restaurant still opens at sign-in, never at setup", async () => {
  const app = await launch(TEST_BUILD, DATA_DIR);
  try {
    const page = await windowWhere(app, isApp);
    await expect(page).toHaveURL(/\/login/);
    expect(app.windows().some((w) => w.url().endsWith("/static/setup.html"))).toBe(false);
    await signIn(page, OWNER.fresh);
    await expect(page).not.toHaveURL(/\/login/, { timeout: 60_000 });
    const staff = await getJson<{ items: Array<{ email: string }> }>(page, "/api/staff");
    expect(staff.body!.data.items.map((u) => u.email)).toEqual([OWNER.email]);
    // Scratch-side proof of isolation: this run's own log, in this run's own folder.
    expect(fs.readFileSync(path.join(DATA_DIR, "logs", "main.log"), "utf8")).toContain(`Aharos ${VERSION} starting`);
  } finally {
    await app.close();
  }
});

test("the unmodified build refuses an authorization signed by any key but RESTORA support's", async () => {
  const dataDir = path.join(SCRATCH, "data shipped");
  fs.mkdirSync(dataDir);
  const app = await launch(REAL_BUILD, dataDir);
  try {
    const { page } = await createRestaurant(app, dataDir);
    const requestCode = await requestCodeFor(page);
    // A correctly formed authorization for this very request, this owner, not expired: only the signer is wrong.
    const authorization = authorize(requestCode);
    await page.getByRole("button", { name: "I have an authorization code" }).click();
    await submitAuthorization(page, authorization, OWNER.fresh);
    await expect(page.getByText(/do not match an open recovery request/)).toBeVisible();
    await goto(page, "/login");
    await signIn(page, OWNER.fresh);
    await expect(page.getByRole("alert").filter({ hasText: /Invalid email or password/ })).toBeVisible();
    await signIn(page, OWNER.forgotten);
    await expect(page).not.toHaveURL(/\/login/, { timeout: 60_000 });
  } finally {
    await app.close();
  }
});
