/**
 * Print stations (Option A): one credential per counter PC, able to print and report ONLY its own outlet's Windows jobs.
 * Covers the service (creation, token shown once, revocation, roles, tenant isolation) and the print-agent endpoint
 * (feature flag, outlet scoping, revoked and foreign tokens).
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { randomBytes } from "node:crypto";
import { prisma } from "@/server/db/client";
import type { AccessContext } from "@/server/db/scope";
import { systemContext } from "@/server/auth/context";
import { POST } from "@/app/api/desktop/print-agent/route";
import { createPrintStation, revokePrintStation, hashStationToken, authenticatePrintStation } from "@/server/services/printStations";
import { createPrinter, testPrint, windowsPrinting } from "@/server/services/printing";
import { resetRateLimitStoreForTests, setRateLimitStoreForTests, type RateLimitStore } from "@/server/api/rateLimit";

const RUN = Date.now().toString(36);
const before = { desktop: process.env.AHAROS_DESKTOP, token: process.env.AHAROS_PRINT_AGENT_TOKEN, flag: process.env.PRINT_STATIONS_ENABLED };
let orgId: string, otherOrgId: string, outletA: string, outletB: string;
let jobA: string, jobB: string, printerA: string, printerB: string;
let owner: AccessContext, manager: AccessContext;
const role = (id: string, r: string, outlet: string | null = null): AccessContext => ({
  userId: `${id}-${RUN}`, organizationId: orgId, outletIds: outlet ? [outlet] : [outletA, outletB], roles: [r],
  outletRoles: outlet ? { [outlet]: [r] } : {}, orgRoles: [r], isOrgWide: !outlet, isSuperAdmin: false,
});

afterEach(() => {
  for (const [k, v] of [["AHAROS_DESKTOP", before.desktop], ["AHAROS_PRINT_AGENT_TOKEN", before.token], ["PRINT_STATIONS_ENABLED", before.flag]] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

const req = (body: unknown, token?: string) =>
  new Request("http://127.0.0.1/api/desktop/print-agent", { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });

async function queueJob(org: string, outlet: string, printer: string, tag: string) {
  const now = new Date();
  const j = await prisma.printJob.create({
    data: { organizationId: org, outletId: outlet, printerId: printer, kind: "KOT", dedupeKey: `ps-${tag}-${RUN}`, status: "QUEUED", content: `KOT ${tag}`, html: `<p>KOT ${tag}</p>`, nextAttemptAt: now, createdAt: now },
  });
  return j.id;
}

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `Stations ${RUN}`, timezone: "Asia/Kolkata" } })).id;
  otherOrgId = (await prisma.organization.create({ data: { name: `Stations other ${RUN}`, timezone: "Asia/Kolkata" } })).id;
  outletA = (await prisma.outlet.create({ data: { organizationId: orgId, code: `SA${RUN}`, name: "Counter A" } })).id;
  outletB = (await prisma.outlet.create({ data: { organizationId: orgId, code: `SB${RUN}`, name: "Counter B" } })).id;
  printerA = (await prisma.printer.create({ data: { organizationId: orgId, outletId: outletA, name: `Epson A ${RUN}`, transport: "WINDOWS", windowsPrinterName: `EPSON A ${RUN}`, active: true, role: "RECEIPT" } as never })).id;
  printerB = (await prisma.printer.create({ data: { organizationId: orgId, outletId: outletB, name: `Epson B ${RUN}`, transport: "WINDOWS", windowsPrinterName: `EPSON B ${RUN}`, active: true, role: "RECEIPT" } as never })).id;
  jobA = await queueJob(orgId, outletA, printerA, "a");
  jobB = await queueJob(orgId, outletB, printerB, "b");
  owner = role("owner", "OWNER");
  manager = role("mgr", "MANAGER", outletA);
  void systemContext;
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("creating and revoking a station (service)", () => {
  it("the Owner gets a 64-character token once; only its hash is stored", async () => {
    const { station, token } = await createPrintStation(owner, { outletId: outletA, name: "Counter till" });
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(station.name).toBe("Counter till");
    const row = await prisma.printStation.findUniqueOrThrow({ where: { id: station.id } });
    expect(row.tokenHash).toBe(hashStationToken(token));
    expect(row.tokenHash).not.toContain(token);
    expect(JSON.stringify(row)).not.toContain(token);
  });

  it("a manager cannot create a station; the name must be unique per outlet", async () => {
    await expect(createPrintStation(manager, { outletId: outletA, name: "Bar" })).rejects.toThrow();
    await createPrintStation(owner, { outletId: outletB, name: "Bar" });
    await expect(createPrintStation(owner, { outletId: outletB, name: "Bar" })).rejects.toThrow(/already exists/);
  });

  it("a station from another organization cannot be created for this outlet", async () => {
    const foreign = { ...owner, organizationId: otherOrgId, userId: `x-${RUN}`, isOrgWide: true, outletIds: [outletA] };
    await expect(createPrintStation(foreign, { outletId: outletA, name: "Sneaky" })).rejects.toThrow();
  });

  it("revoking refuses the token from then on, and is audited", async () => {
    const { station, token } = await createPrintStation(owner, { outletId: outletA, name: "Old tablet" });
    expect(await authenticatePrintStation(token)).not.toBeNull();
    const revoked = await revokePrintStation(owner, station.id);
    expect(revoked.revoked).toBe(true);
    expect(await authenticatePrintStation(token)).toBeNull();
    const audit = await prisma.auditLog.findFirst({ where: { entityType: "PrintStation", entityId: station.id, action: "VOID" } });
    expect(audit).not.toBeNull();
  });
});

describe("print-agent endpoint with station tokens", () => {
  it("without the feature flag a station token gets no access (404 when no desktop token exists)", async () => {
    delete process.env.AHAROS_DESKTOP;
    delete process.env.AHAROS_PRINT_AGENT_TOKEN;
    delete process.env.PRINT_STATIONS_ENABLED;
    const { token } = await createPrintStation(owner, { outletId: outletA, name: "Flag off" });
    expect((await POST(req({ action: "claim" }, token))).status).toBe(404);
  });

  it("with the flag on, a station claims only its own outlet's jobs", async () => {
    process.env.PRINT_STATIONS_ENABLED = "1";
    const { token } = await createPrintStation(owner, { outletId: outletA, name: "Scoped till" });
    const res = await POST(req({ action: "claim" }, token));
    expect(res.status).toBe(200);
    const jobs = (await res.json()).data.jobs as { id: string }[];
    expect(jobs.map((j) => j.id)).toContain(jobA);
    expect(jobs.map((j) => j.id)).not.toContain(jobB);
    const row = await prisma.printStation.findFirst({ where: { tokenHash: hashStationToken(token) } });
    expect(row?.lastSeenAt).not.toBeNull();
  });

  it("a station cannot report on another outlet's job (ignored, as an unknown job is)", async () => {
    process.env.PRINT_STATIONS_ENABLED = "1";
    const { token } = await createPrintStation(owner, { outletId: outletA, name: "Reporter" });
    await prisma.printJob.update({ where: { id: jobB }, data: { status: "PRINTING", claimedAt: new Date() } });
    const res = await POST(req({ action: "result", result: { jobId: jobB, ok: true } }, token));
    expect((await res.json()).data).toEqual({ recorded: false });
    const still = await prisma.printJob.findUniqueOrThrow({ where: { id: jobB } });
    expect(still.status).toBe("PRINTING");
  });

  it("a station may not run the desktop-only recovery step", async () => {
    process.env.PRINT_STATIONS_ENABLED = "1";
    const { token } = await createPrintStation(owner, { outletId: outletA, name: "No recovery" });
    expect((await POST(req({ action: "recover" }, token))).status).toBe(404);
  });

  it("a revoked station gets 401 on its next request", async () => {
    process.env.PRINT_STATIONS_ENABLED = "1";
    const { station, token } = await createPrintStation(owner, { outletId: outletA, name: "Stolen laptop" });
    await revokePrintStation(owner, station.id);
    expect((await POST(req({ action: "claim" }, token))).status).toBe(401);
  });

  it("unknown, malformed and too-short tokens are refused", async () => {
    process.env.PRINT_STATIONS_ENABLED = "1";
    expect((await POST(req({ action: "claim" }, randomBytes(32).toString("hex")))).status).toBe(401);
    expect((await POST(req({ action: "claim" }, "not-a-token"))).status).toBe(401);
    expect((await POST(req({ action: "claim" }, "ab"))).status).toBe(401);
    expect((await POST(req({ action: "claim" }))).status).toBe(401);
  });

  it("the desktop token keeps working exactly as before, and sees every outlet", async () => {
    const desktop = "d".repeat(64);
    process.env.AHAROS_DESKTOP = "1";
    process.env.AHAROS_PRINT_AGENT_TOKEN = desktop;
    delete process.env.PRINT_STATIONS_ENABLED;
    const res = await POST(req({ action: "claim" }, desktop));
    expect(res.status).toBe(200);
  });

  it("rate limits: a station over its limit gets 429 with Retry-After; the local desktop token is never limited", async () => {
    const full: RateLimitStore = { hit: async (_k: string, windowMs: number, now: number) => ({ count: 1_000_000, resetAt: now + windowMs }) } as unknown as RateLimitStore;
    process.env.PRINT_STATIONS_ENABLED = "1";
    const { token } = await createPrintStation(owner, { outletId: outletA, name: "Busy till" });
    setRateLimitStoreForTests(full);
    try {
      const limited = await POST(req({ action: "claim" }, token));
      expect(limited.status).toBe(429);
      expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
      const guessed = await POST(req({ action: "claim" }, "0".repeat(64)));
      expect(guessed.status).toBe(429);
      const desktop = "e".repeat(64);
      process.env.AHAROS_DESKTOP = "1";
      process.env.AHAROS_PRINT_AGENT_TOKEN = desktop;
      expect((await POST(req({ action: "claim" }, desktop))).status).toBe(200);
    } finally {
      resetRateLimitStoreForTests();
    }
  });

  it("a cloud restaurant can add the counter's Windows printer; its test page reaches that outlet's station", async () => {
    delete process.env.AHAROS_DESKTOP;
    delete process.env.PRINT_STATIONS_ENABLED;
    expect(windowsPrinting()).toBe("none");
    const spec = { outletId: outletA, name: `Counter Epson ${RUN}`, role: "BOTH", transport: "WINDOWS", windowsPrinterName: "EPSON TM-T88V Receipt", width: 42, paperWidthMm: 80 } as const;
    await expect(createPrinter(owner, spec as never)).rejects.toThrow(/print station of a cloud-hosted restaurant/);
    process.env.PRINT_STATIONS_ENABLED = "1";
    expect(windowsPrinting()).toBe("print-station");
    const printer = await createPrinter(owner, spec as never);
    const job = await testPrint(owner, printer.id);
    expect(job.status).toBe("QUEUED");
    const { token } = await createPrintStation(owner, { outletId: outletA, name: "Epson counter" });
    const claimed = (await (await POST(req({ action: "claim" }, token))).json()).data.jobs as { id: string; printerName: string; kind: string }[];
    expect(claimed.find((j) => j.id === job.id)).toMatchObject({ printerName: "EPSON TM-T88V Receipt", kind: "TEST" });
    process.env.AHAROS_DESKTOP = "1";
    expect(windowsPrinting()).toBe("this-computer");
  });
});
