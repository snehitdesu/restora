import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { cleanOldInstallers, compareVersions, shouldPrompt, SNOOZE_MS, DEFAULT_UPDATE_ORIGIN, downloadInstaller, fetchLatest, INSTALLER_ARGS, newerRelease, parseLatest, updateOrigin, UpdateVerificationError, type LatestRelease } from "../../desktop/main/updater";

const ORIGIN = "https://restora-app.antideploy.app";
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const body = (bytes: Buffer, over: Record<string, unknown> = {}) => ({ version: "1.0.0-rc.10", testBuild: true, windows: { file: "RESTORA-Setup-1.0.0-rc.10.exe", bytes: bytes.length, sha256: sha(bytes) }, ...over });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "restora-upd-"));
const respond = (data: Buffer | object, status = 200) =>
  (async () => new Response(Buffer.isBuffer(data) ? new Uint8Array(data) : JSON.stringify(data), { status })) as unknown as typeof fetch;

describe("versions", () => {
  it.each([
    ["1.0.0-rc.9", "1.0.0-rc.10", -1],
    ["1.0.0-rc.10", "1.0.0-rc.9", 1],
    ["1.0.0-rc.9", "1.0.0", -1],
    ["1.0.0", "1.0.0-rc.12", 1],
    ["1.0.0", "1.0.1", -1],
    ["1.2.0", "1.10.0", -1],
    ["1.0.0-rc.9", "1.0.0-rc.9", 0],
    ["garbage", "1.0.0", 0],
  ])("%s vs %s → %i", (a, b, want) => {
    expect(Math.sign(compareVersions(a, b))).toBe(want);
  });

  it("only a strictly newer release is offered", () => {
    const r = parseLatest(body(Buffer.from("x")), ORIGIN)!;
    expect(newerRelease("1.0.0-rc.9", r)?.version).toBe("1.0.0-rc.10");
    expect(newerRelease("1.0.0-rc.10", r)).toBeNull();
    expect(newerRelease("1.0.0", r)).toBeNull();
    expect(newerRelease("1.0.0-rc.9", null)).toBeNull();
  });
});

describe("where updates come from", () => {
  it("plain https origins only; anything else is the RESTORA website", () => {
    expect(updateOrigin(undefined)).toBe(DEFAULT_UPDATE_ORIGIN);
    expect(updateOrigin("https://restoraos.in/")).toBe("https://restoraos.in");
    for (const bad of ["http://restoraos.in", "https://u:p@restoraos.in", "https://restoraos.in/x", "https://restoraos.in/?a=1", "not a url", 42]) expect(updateOrigin(bad)).toBe(DEFAULT_UPDATE_ORIGIN);
  });

  it("the installer address is built from the origin, never taken from the answer", () => {
    const r = parseLatest({ ...body(Buffer.from("x")), url: "https://evil.example/x.exe" }, ORIGIN)!;
    expect(r.installer.url).toBe(`${ORIGIN}/download/windows`);
  });

  it("refuses malformed answers", () => {
    const ok = body(Buffer.from("x"));
    expect(parseLatest(null, ORIGIN)).toBeNull();
    expect(parseLatest({ ...ok, version: "rc9" }, ORIGIN)).toBeNull();
    expect(parseLatest({ ...ok, windows: null }, ORIGIN)).toBeNull();
    expect(parseLatest({ ...ok, windows: { ...ok.windows, file: "..\\evil.exe" } }, ORIGIN)).toBeNull();
    expect(parseLatest({ ...ok, windows: { ...ok.windows, sha256: "abc" } }, ORIGIN)).toBeNull();
    expect(parseLatest({ ...ok, windows: { ...ok.windows, bytes: -1 } }, ORIGIN)).toBeNull();
    expect(parseLatest({ ...ok, windows: { ...ok.windows, bytes: 5e9 } }, ORIGIN)).toBeNull();
  });

  it("fetchLatest reads /download/latest.json; a 404 means nothing is published", async () => {
    let asked = "";
    const f = (async (u: string) => {
      asked = u;
      return new Response(JSON.stringify(body(Buffer.from("x"))));
    }) as unknown as typeof fetch;
    expect((await fetchLatest(ORIGIN, f))?.version).toBe("1.0.0-rc.10");
    expect(asked).toBe(`${ORIGIN}/download/latest.json`);
    expect(await fetchLatest(ORIGIN, respond({ error: "none" }, 404))).toBeNull();
  });
});

describe("downloading the installer", () => {
  const bytes = Buffer.from("MZ pretend installer ".repeat(5000));
  const release = (b = bytes): LatestRelease => parseLatest(body(b), ORIGIN)!;

  it("keeps a download whose size and SHA-256 match, reporting progress", async () => {
    const dir = tmp();
    const seen: number[] = [];
    const file = await downloadInstaller(release(), dir, { fetchImpl: respond(bytes), onProgress: (f) => seen.push(f) });
    expect(path.basename(file)).toBe("RESTORA-Setup-1.0.0-rc.10.exe");
    expect(sha(fs.readFileSync(file))).toBe(sha(bytes));
    expect(seen.at(-1)).toBe(1);
    expect(fs.readdirSync(dir)).toEqual(["RESTORA-Setup-1.0.0-rc.10.exe"]);
  });

  it("discards a download that differs from the published installer", async () => {
    const dir = tmp();
    const tampered = Buffer.from(bytes);
    tampered[10] ^= 1;
    await expect(downloadInstaller(release(), dir, { fetchImpl: respond(tampered) })).rejects.toBeInstanceOf(UpdateVerificationError);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("discards a download that is shorter or longer than published (e.g. a page instead of the file)", async () => {
    const dir = tmp();
    await expect(downloadInstaller(release(), dir, { fetchImpl: respond(bytes.subarray(0, 100)) })).rejects.toBeInstanceOf(UpdateVerificationError);
    await expect(downloadInstaller(release(), dir, { fetchImpl: respond(Buffer.concat([bytes, Buffer.from("extra")])) })).rejects.toBeInstanceOf(UpdateVerificationError);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("a failed request installs nothing", async () => {
    const dir = tmp();
    await expect(downloadInstaller(release(), dir, { fetchImpl: respond(Buffer.from("no"), 503) })).rejects.toThrow(/HTTP 503/);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("reuses an already verified installer without downloading again", async () => {
    const dir = tmp();
    await downloadInstaller(release(), dir, { fetchImpl: respond(bytes) });
    const never = (async () => {
      throw new Error("should not download");
    }) as unknown as typeof fetch;
    await expect(downloadInstaller(release(), dir, { fetchImpl: never })).resolves.toMatch(/RESTORA-Setup-1\.0\.0-rc\.10\.exe$/);
  });

  it("cleans installers left by earlier updates, keeping the current one", () => {
    const dir = tmp();
    for (const f of ["RESTORA-Setup-1.0.0-rc.9.exe", "RESTORA-Setup-1.0.0-rc.10.exe", "RESTORA-Setup-1.0.0-rc.10.exe.part", "notes.txt"]) fs.writeFileSync(path.join(dir, f), "x");
    cleanOldInstallers(dir, "RESTORA-Setup-1.0.0-rc.10.exe");
    expect(fs.readdirSync(dir).sort()).toEqual(["RESTORA-Setup-1.0.0-rc.10.exe", "notes.txt"]);
  });

  it("runs the installer silently in the same place and reopens RESTORA", () => {
    expect([...INSTALLER_ARGS]).toEqual(["/S", "--updated", "--force-run"]);
  });
});

describe("main process wiring", () => {
  const main = fs.readFileSync(path.join(process.cwd(), "desktop/main/main.ts"), "utf8");
  it("installing is never automatic: only installUpdate() starts it, after the Owner confirms", () => {
    expect(main).toMatch(/Only the restaurant Owner can install an update/);
    expect(main).toMatch(/buttons: \["Install now", "Later"\], defaultId: 1/);
    expect(main.match(/pendingInstaller = file;/g)?.length).toBe(1);
  });
  it("a local restaurant is backed up before the installer runs, and the installer starts only after RESTORA has closed", () => {
    expect(main).toMatch(/The backup before the update failed, so nothing was installed/);
    expect(main).toMatch(/app\.on\("will-quit"[\s\S]{0,200}spawn\(file, \[\.\.\.INSTALLER_ARGS\]/);
  });
});

describe("cloud mode pop-up", () => {
  const now = new Date("2026-12-10T10:00:00Z");
  it("asks for a new version; after Later, not again for a day; a newer version asks at once", () => {
    expect(shouldPrompt("1.0.0-rc.10", undefined, now)).toBe(true);
    const later = { snoozedVersion: "1.0.0-rc.10", snoozedUntil: new Date(now.getTime() + SNOOZE_MS).toISOString() };
    expect(shouldPrompt("1.0.0-rc.10", later, now)).toBe(false);
    expect(shouldPrompt("1.0.0-rc.10", later, new Date(now.getTime() + SNOOZE_MS))).toBe(true);
    expect(shouldPrompt("1.0.0-rc.11", later, now)).toBe(true);
    expect(shouldPrompt("1.0.0-rc.10", { snoozedVersion: "1.0.0-rc.10", snoozedUntil: "garbage" }, now)).toBe(true);
    expect(SNOOZE_MS).toBe(24 * 60 * 60_000);
  });

  it("the pop-up is the install confirmation, only in cloud mode, and Later is remembered", () => {
    const main = fs.readFileSync(path.join(process.cwd(), "desktop/main/main.ts"), "utf8");
    expect(main).toMatch(/const popUp = !manual && newer && cloud\(\) && !updating && shouldPrompt\(newer\.version, config\?\.updates\)/);
    expect(main).toMatch(/if \(popUp && newer\) \{\s*const r = await installUpdate\(\);/);
    expect(main).toMatch(/snoozedUntil: new Date\(Date\.now\(\) \+ SNOOZE_MS\)/);
  });
});
