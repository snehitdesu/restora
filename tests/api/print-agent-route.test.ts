/**
 * POST /api/desktop/print-agent: exists only inside RESTORA Desktop with the per-launch token; anything else is
 * refused before the print queue is touched.
 */
import { describe, it, expect, afterEach } from "vitest";
import { POST } from "@/app/api/desktop/print-agent/route";

const TOKEN = "a".repeat(64);
const before = { desktop: process.env.AHAROS_DESKTOP, token: process.env.AHAROS_PRINT_AGENT_TOKEN };
afterEach(() => {
  for (const [k, v] of [["AHAROS_DESKTOP", before.desktop], ["AHAROS_PRINT_AGENT_TOKEN", before.token]] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

const req = (body: unknown, auth?: string) => new Request("http://127.0.0.1/api/desktop/print-agent", { method: "POST", headers: { "content-type": "application/json", ...(auth ? { authorization: auth } : {}) }, body: JSON.stringify(body) });

describe("print agent endpoint", () => {
  it("does not exist outside RESTORA Desktop or without a (long enough) token", async () => {
    delete process.env.AHAROS_DESKTOP;
    process.env.AHAROS_PRINT_AGENT_TOKEN = TOKEN;
    expect((await POST(req({ action: "claim" }, `Bearer ${TOKEN}`))).status).toBe(404);
    process.env.AHAROS_DESKTOP = "1";
    process.env.AHAROS_PRINT_AGENT_TOKEN = "short";
    expect((await POST(req({ action: "claim" }, "Bearer short"))).status).toBe(404);
  });

  it("refuses a missing or wrong token (a session cookie is not enough)", async () => {
    process.env.AHAROS_DESKTOP = "1";
    process.env.AHAROS_PRINT_AGENT_TOKEN = TOKEN;
    expect((await POST(req({ action: "claim" }))).status).toBe(401);
    expect((await POST(req({ action: "claim" }, `Bearer ${"b".repeat(64)}`))).status).toBe(401);
    expect((await POST(req({ action: "claim" }, `Bearer ${TOKEN}x`))).status).toBe(401);
  });

  it("validates the body; with the token it claims and records", async () => {
    process.env.AHAROS_DESKTOP = "1";
    process.env.AHAROS_PRINT_AGENT_TOKEN = TOKEN;
    expect((await POST(req({ action: "print-everything" }, `Bearer ${TOKEN}`))).status).toBe(400);
    expect((await POST(req({ action: "result", result: { jobId: "x", ok: "yes" } }, `Bearer ${TOKEN}`))).status).toBe(400);
    const claim = await POST(req({ action: "claim" }, `Bearer ${TOKEN}`));
    expect(claim.status).toBe(200);
    expect((await claim.json()).data.jobs).toBeInstanceOf(Array);
    const unknown = await POST(req({ action: "result", result: { jobId: "no-such-job", ok: true } }, `Bearer ${TOKEN}`));
    expect((await unknown.json()).data).toEqual({ recorded: false });
  });

  it("bounds the body before parsing it (size cap, then shape bounds)", async () => {
    process.env.AHAROS_DESKTOP = "1";
    process.env.AHAROS_PRINT_AGENT_TOKEN = TOKEN;
    const oversized = await POST(req({ action: "claim", pad: "x".repeat(20_000) }, `Bearer ${TOKEN}`));
    expect(oversized.status).toBe(413);
    const wide = await POST(req({ action: "result", result: Array.from({ length: 5_000 }, () => 0) }, `Bearer ${TOKEN}`));
    expect(wide.status).toBe(400);
    const raw = new Request("http://127.0.0.1/api/desktop/print-agent", { method: "POST", headers: { authorization: `Bearer ${TOKEN}` }, body: "{not json" });
    expect((await POST(raw)).status).toBe(400);
  });
});
