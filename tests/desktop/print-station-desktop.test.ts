/**
 * Option A step 4, the counter PC of a cloud restaurant: the mode page's print-station token (validation, keep / clear /
 * set), its storage in config.json (encrypted like the install secret), and the print agent in station mode (no
 * "recover", status for the Printing Status dialog). Pure Node: no Electron.
 */
import { describe, it, expect, vi } from "vitest";
import { nextPrintStation, validateModeChoice } from "../../desktop/main/cloudMode";
import { openPrintStationToken, sealPrintStationToken, type SecretCodec } from "../../desktop/main/config";
import { PrintAgent, type AgentJob } from "../../desktop/main/printAgent";

const TOKEN = "ab".repeat(32);
const SITE = "https://coders-cafe.example.com";
const fakeDpapi: SecretCodec = { available: true, encrypt: (s) => `enc:${Buffer.from(s).toString("base64")}`, decrypt: (v) => Buffer.from(v.slice(4), "base64").toString() };
const noKeyStore: SecretCodec = { available: false, encrypt: () => { throw new Error("no key store"); }, decrypt: () => { throw new Error("no key store"); } };

describe("mode page: print station token", () => {
  it("is optional in cloud mode; when given it must be 64 hex characters (spaces and capitals forgiven)", () => {
    expect(validateModeChoice({ mode: "cloud", cloudOrigin: SITE })).toEqual({ ok: true, value: { mode: "cloud", origin: SITE } });
    expect(validateModeChoice({ mode: "cloud", cloudOrigin: SITE, printStationToken: "" })).toEqual({ ok: true, value: { mode: "cloud", origin: SITE } });
    expect(validateModeChoice({ mode: "cloud", cloudOrigin: SITE, printStationToken: `  ${TOKEN.toUpperCase()} ` })).toEqual({ ok: true, value: { mode: "cloud", origin: SITE, printStationToken: TOKEN } });
    expect(validateModeChoice({ mode: "cloud", cloudOrigin: SITE, printStationToken: "abc" })).toMatchObject({ ok: false, error: expect.stringMatching(/64 characters/) });
    expect(validateModeChoice({ mode: "cloud", cloudOrigin: SITE, printStationToken: `${TOKEN}zz` }).ok).toBe(false);
    expect(validateModeChoice({ mode: "cloud", cloudOrigin: SITE, printStationToken: 42 }).ok).toBe(false);
  });

  it("a local restaurant takes no token; unknown fields are still refused", () => {
    expect(validateModeChoice({ mode: "local", printStationToken: TOKEN })).toMatchObject({ ok: false });
    expect(validateModeChoice({ mode: "local", printStationToken: "" })).toEqual({ ok: true, value: { mode: "local" } });
    expect(validateModeChoice({ mode: "cloud", cloudOrigin: SITE, printerToken: TOKEN })).toMatchObject({ ok: false, error: expect.stringMatching(/Unexpected field/) });
  });

  it("set when a new token is given; kept when the same address is confirmed; cleared for local or another address", () => {
    expect(nextPrintStation(SITE, { mode: "cloud", origin: SITE, printStationToken: TOKEN })).toBe("set");
    expect(nextPrintStation(SITE, { mode: "cloud", origin: SITE })).toBe("keep");
    expect(nextPrintStation(SITE, { mode: "cloud", origin: "https://other.example.com" })).toBe("clear");
    expect(nextPrintStation(undefined, { mode: "cloud", origin: SITE })).toBe("clear");
    expect(nextPrintStation(SITE, { mode: "local" })).toBe("clear");
  });
});

describe("token storage in config.json", () => {
  it("is encrypted with the OS key store when available, and reads back", () => {
    const sealed = sealPrintStationToken(TOKEN, fakeDpapi);
    expect(sealed.enc).toBe("dpapi");
    expect(sealed.value).not.toContain(TOKEN);
    expect(openPrintStationToken({ printStation: sealed }, fakeDpapi)).toBe(TOKEN);
  });

  it("falls back to plain only without a key store (as the install secret does)", () => {
    const sealed = sealPrintStationToken(TOKEN, noKeyStore);
    expect(sealed).toEqual({ enc: "plain", value: TOKEN });
    expect(openPrintStationToken({ printStation: sealed }, noKeyStore)).toBe(TOKEN);
  });

  it("no token, an unreadable one (another Windows user) or a damaged one gives null: the PC simply does not print", () => {
    expect(openPrintStationToken({}, fakeDpapi)).toBeNull();
    expect(openPrintStationToken({ printStation: sealPrintStationToken(TOKEN, fakeDpapi) }, noKeyStore)).toBeNull();
    expect(openPrintStationToken({ printStation: { enc: "dpapi", value: "garbage" } }, { ...fakeDpapi, decrypt: () => { throw new Error("bad"); } })).toBeNull();
    expect(openPrintStationToken({ printStation: { enc: "plain", value: "not-a-token" } }, fakeDpapi)).toBeNull();
  });
});

describe("print agent in station mode", () => {
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const job = (id: string): AgentJob => ({ id, kind: "KOT", printerName: "EPSON TM-T88V Receipt", html: "<p>KOT</p>" });

  it("never sends recover (the hosted server sweeps unreported jobs); claims, prints and reports", async () => {
    const calls: Record<string, unknown>[] = [];
    let queue: AgentJob[][] = [[job("k1")]];
    const call = vi.fn(async (b: Record<string, unknown>) => {
      calls.push(b);
      if (b.action === "recover") throw new Error("print queue answered 404: Unknown endpoint");
      if (b.action === "claim") return { jobs: queue.shift() ?? [] };
      return { recorded: true };
    });
    const agent = new PrintAgent({ call, listPrinters: async () => ["EPSON TM-T88V Receipt"], print: async () => ({ ok: true, simulated: false }), log }, { recoverOnStart: false });
    await agent.tick();
    expect(calls.map((c) => c.action)).toEqual(["claim", "result"]);
    expect(calls[1]).toEqual({ action: "result", result: { jobId: "k1", ok: true, simulated: false } });
    queue = [];
  });

  it("reports its status: last contact, last print, count, and the last problem until the next good contact", async () => {
    let down = false;
    const call = vi.fn(async (b: Record<string, unknown>) => {
      if (down) throw new Error("print queue answered 503");
      return b.action === "claim" ? { jobs: [job("k2")] } : { recorded: true };
    });
    const agent = new PrintAgent({ call, listPrinters: async () => ["EPSON TM-T88V Receipt"], print: async () => ({ ok: true, simulated: false }), log }, { recoverOnStart: false });
    expect(agent.status()).toEqual({ lastContactAt: null, lastPrintAt: null, printed: 0, problem: null });
    await agent.tick();
    const ok = agent.status();
    expect(ok.lastContactAt).toBeInstanceOf(Date);
    expect(ok.lastPrintAt).toBeInstanceOf(Date);
    expect(ok.printed).toBe(1);
    expect(ok.problem).toBeNull();
    down = true;
    await agent.tick();
    expect(agent.status().problem).toMatch(/503/);
    down = false;
    await agent.tick();
    expect(agent.status().problem).toBeNull();
  });

  it("the local desktop agent still recovers first (unchanged)", async () => {
    const actions: unknown[] = [];
    const call = vi.fn(async (b: Record<string, unknown>) => { actions.push(b.action); return b.action === "recover" ? { interrupted: 0 } : { jobs: [] }; });
    await new PrintAgent({ call, listPrinters: async () => [], print: async () => ({ ok: true, simulated: false }), log }).tick();
    expect(actions).toEqual(["recover", "claim"]);
  });
});
