/**
 * Desktop print agent loop (desktop/main/printAgent.ts) against a fake server and fake Windows printers:
 * recover first, claim, print each job to the named printer, report; printer missing = retryable failure without
 * printing; a report the server did not take is kept and re-sent before new work is taken.
 */
import { describe, it, expect, vi } from "vitest";
import { agentCaller, PrintAgent, type AgentJob, type AgentPrintOutcome } from "../../desktop/main/printAgent";

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const job = (id: string, printerName = "EPSON TM-T82III Receipt"): AgentJob => ({ id, kind: "KOT", printerName, html: "<p>KOT</p>" });

function fakeServer(queue: AgentJob[][]) {
  const calls: Array<Record<string, unknown>> = [];
  let down = false;
  const call = vi.fn(async (body: Record<string, unknown>) => {
    if (down) throw new Error("print queue answered 503");
    calls.push(body);
    if (body.action === "recover") return { interrupted: 0 };
    if (body.action === "claim") return { jobs: queue.shift() ?? [] };
    return { recorded: true };
  });
  return { call, calls, setDown: (d: boolean) => (down = d), results: () => calls.filter((c) => c.action === "result").map((c) => c.result as Record<string, unknown>) };
}

describe("PrintAgent", () => {
  it("recovers once, then prints each claimed job silently to its Windows printer and reports SPOOLED-able success", async () => {
    const server = fakeServer([[job("a"), job("b", "Kitchen TM-T20")]]);
    const printed: string[] = [];
    const agent = new PrintAgent({ call: server.call, listPrinters: async () => ["EPSON TM-T82III Receipt", "Kitchen TM-T20"], print: async (j) => (printed.push(`${j.id}@${j.printerName}`), { ok: true, simulated: false }), log });
    await agent.tick();
    await agent.tick();
    expect(server.calls.filter((c) => c.action === "recover")).toHaveLength(1);
    expect(server.calls[0].action).toBe("recover");
    expect(printed).toEqual(["a@EPSON TM-T82III Receipt", "b@Kitchen TM-T20"]);
    expect(server.results()).toEqual([{ jobId: "a", ok: true, simulated: false }, { jobId: "b", ok: true, simulated: false }]);
  });

  it("a printer Windows does not list (USB unplugged) is reported retryable and nothing is printed", async () => {
    const server = fakeServer([[job("a")]]);
    const print = vi.fn<(j: AgentJob) => Promise<AgentPrintOutcome>>();
    await new PrintAgent({ call: server.call, listPrinters: async () => ["Microsoft Print to PDF"], print, log }).tick();
    expect(print).not.toHaveBeenCalled();
    expect(server.results()[0]).toMatchObject({ jobId: "a", ok: false, retryable: true, error: expect.stringMatching(/does not list the printer/) });
  });

  it("passes the driver's outcome through: a refused job is retryable, a timeout is not", async () => {
    const server = fakeServer([[job("a"), job("b")]]);
    const outcomes: AgentPrintOutcome[] = [{ ok: false, error: "Print job failed", retryable: true }, { ok: false, error: "Windows did not answer within 60 s", retryable: false }];
    await new PrintAgent({ call: server.call, listPrinters: async () => ["EPSON TM-T82III Receipt"], print: async () => outcomes.shift()!, log }).tick();
    expect(server.results()).toEqual([
      { jobId: "a", ok: false, error: "Print job failed", retryable: true },
      { jobId: "b", ok: false, error: "Windows did not answer within 60 s", retryable: false },
    ]);
  });

  it("keeps a report the server did not take (restarting) and sends it before taking new work; every claimed job still prints", async () => {
    const server = fakeServer([[job("a"), job("b")], [job("c")]]);
    const printed: string[] = [];
    let n = 0;
    const call = vi.fn(async (body: Record<string, unknown>) => {
      if (body.action === "result" && n++ === 0) throw new Error("print queue answered 503"); // first report lost
      return server.call(body);
    });
    const agent = new PrintAgent({ call, listPrinters: async () => ["EPSON TM-T82III Receipt"], print: async (j) => (printed.push(j.id), { ok: true, simulated: false }), log });
    await agent.tick();
    expect(printed).toEqual(["a", "b"]); // b printed although a's report failed
    expect(server.results().map((r) => r.jobId)).toEqual(["a", "b"]); // a re-sent within the same pass, in order
    await agent.tick();
    expect(printed).toEqual(["a", "b", "c"]);
    expect(server.results().map((r) => r.jobId)).toEqual(["a", "b", "c"]);
  });

  it("server down: no claim, no print, the problem is logged once; it resumes when the server is back", async () => {
    const server = fakeServer([[job("a")]]);
    server.setDown(true);
    const print = vi.fn(async () => ({ ok: true as const, simulated: false }));
    const warn = vi.fn();
    const agent = new PrintAgent({ call: server.call, listPrinters: async () => ["EPSON TM-T82III Receipt"], print, log: { ...log, warn } });
    await agent.tick();
    await agent.tick();
    expect(print).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    server.setDown(false);
    await agent.tick();
    expect(print).toHaveBeenCalledTimes(1);
  });

  it("overlapping ticks share one pass (a job is never printed twice by the same agent)", async () => {
    const server = fakeServer([[job("a")]]);
    const print = vi.fn(async () => ({ ok: true as const, simulated: false }));
    const agent = new PrintAgent({ call: server.call, listPrinters: async () => ["EPSON TM-T82III Receipt"], print, log });
    await Promise.all([agent.tick(), agent.tick(), agent.tick()]);
    expect(print).toHaveBeenCalledTimes(1);
  });
});

describe("agentCaller", () => {
  it("POSTs JSON with the bearer token to the loopback server and returns data; errors on non-OK", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ ok: true, data: { jobs: [] } }), { status: 200 }));
    const call = agentCaller(() => "http://127.0.0.1:37310", "t".repeat(64), fetchImpl as unknown as typeof fetch);
    expect(await call({ action: "claim" })).toEqual({ jobs: [] });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://127.0.0.1:37310/api/desktop/print-agent");
    expect((init.headers as Record<string, string>).authorization).toBe(`Bearer ${"t".repeat(64)}`);
    const failing = agentCaller(() => "http://127.0.0.1:1", "x".repeat(64), (async () => new Response(JSON.stringify({ ok: false, error: { message: "Authentication required" } }), { status: 401 })) as unknown as typeof fetch);
    await expect(failing({ action: "claim" })).rejects.toThrow(/401: Authentication required/);
    await expect(agentCaller(() => null, "x", fetchImpl as unknown as typeof fetch)({ action: "claim" })).rejects.toThrow(/not running/);
  });
});
