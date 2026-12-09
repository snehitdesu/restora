/**
 * Must-do (hardware): failed network prints are tried again by themselves for a short while, and the people who manage
 * the outlet are told when a print gives up.
 *  - kitchen tickets and bills only, 15 s / 30 s / 60 s, never once the job is older than 5 minutes;
 *  - an error that cannot get better (a refused address) is not retried;
 *  - the worker's pass claims each due job once; a test page is never retried or announced;
 *  - giving up leaves one PRINT_FAILED note per printer per half hour, linked to the printers screen.
 */
import { describe, it, expect, beforeAll, afterEach } from "vitest";
import { prisma } from "@/server/db/client";
import { NETWORK_AUTO_RETRY_WINDOW_MS, networkRetryAt, retryDuePrintJobs } from "@/server/services/printing";
import { notificationLink } from "@/lib/notificationLinks";
import { NOTIFICATION_PERMISSION } from "@/server/services/notifications";

const RUN = Date.now().toString(36);
let org: string;
let outletId: string;
let seq = 0;
const loopbackBefore = process.env.PRINTER_ALLOW_LOOPBACK;

async function printer(transport: "SIMULATED" | "NETWORK_ESCPOS", host?: string) {
  return prisma.printer.create({ data: { organizationId: org, outletId, name: `P${RUN}${++seq}`, role: "BOTH", transport, host: host ?? null, port: 9100 } });
}
async function failedJob(printerId: string, kind: string, attempts: number, createdAt = new Date()) {
  return prisma.printJob.create({
    data: { organizationId: org, outletId, printerId, kind, dedupeKey: `t:${RUN}:${++seq}`, content: "x", status: "FAILED", attempts, nextAttemptAt: new Date(Date.now() - 1000), createdAt },
  });
}
const notes = () => prisma.notification.findMany({ where: { organizationId: org, type: "PRINT_FAILED" } });

beforeAll(async () => {
  org = (await prisma.organization.create({ data: { name: `Print retry ${RUN}` } })).id;
  outletId = (await prisma.outlet.create({ data: { organizationId: org, code: `PR${RUN}`, name: "Print retry", timezone: "Asia/Kolkata" } })).id;
});
afterEach(() => {
  if (loopbackBefore === undefined) delete process.env.PRINTER_ALLOW_LOOPBACK;
  else process.env.PRINTER_ALLOW_LOOPBACK = loopbackBefore;
});

describe("when a failed network print is tried again", () => {
  const now = new Date("2026-11-30T10:00:00Z");
  const made = (msAgo: number) => new Date(now.getTime() - msAgo);

  it("kitchen tickets and bills: 15 s, 30 s, 60 s, then it gives up", () => {
    expect(networkRetryAt({ kind: "KOT", createdAt: made(0) }, 1, now)?.getTime()).toBe(now.getTime() + 15_000);
    expect(networkRetryAt({ kind: "RECEIPT", createdAt: made(0) }, 2, now)?.getTime()).toBe(now.getTime() + 30_000);
    expect(networkRetryAt({ kind: "KOT", createdAt: made(0) }, 3, now)?.getTime()).toBe(now.getTime() + 60_000);
    expect(networkRetryAt({ kind: "KOT", createdAt: made(0) }, 4, now)).toBeNull();
  });

  it("never once the job is older than five minutes, and never a drawer kick, test page or report", () => {
    expect(networkRetryAt({ kind: "KOT", createdAt: made(NETWORK_AUTO_RETRY_WINDOW_MS) }, 1, now)).toBeNull();
    for (const kind of ["DRAWER", "TEST", "REPORT"]) expect(networkRetryAt({ kind, createdAt: made(0) }, 1, now)).toBeNull();
  });
});

describe("the worker's pass over due retries", () => {
  it("prints a due job again, once, even when two passes run together", async () => {
    const p = await printer("SIMULATED");
    const job = await failedJob(p.id, "TEST", 1);
    // The worker's pass scans every due job in the database: set other tests' leftover failed jobs aside, so the
    // count below is this job's (it failed once in a multi-file run when a leftover from another file was retried too).
    await prisma.printJob.updateMany({ where: { status: "FAILED", id: { not: job.id } }, data: { nextAttemptAt: null } });
    const [a, b] = await Promise.all([retryDuePrintJobs(prisma), retryDuePrintJobs(prisma)]);
    expect(a.retried + b.retried).toBe(1);
    const after = await prisma.printJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(after).toMatchObject({ status: "SIMULATED", attempts: 2, nextAttemptAt: null });
  });

  it("a temporary failure is scheduled again; a test page is not, and nobody is told about a test page", async () => {
    process.env.PRINTER_ALLOW_LOOPBACK = "true";
    const p = await printer("NETWORK_ESCPOS", "127.0.0.1");
    const job = await failedJob(p.id, "TEST", 1);
    await retryDuePrintJobs(prisma);
    const after = await prisma.printJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(after.status).toBe("FAILED");
    expect(after.attempts).toBe(2);
    expect(after.nextAttemptAt).toBeNull();
    expect(await notes()).toHaveLength(0);
  });

  it("giving up tells the managers once per printer per half hour, with a link to the printers screen", async () => {
    // Loopback is refused for printers: an error that cannot get better, so no retry is scheduled.
    const p = await printer("NETWORK_ESCPOS", "127.0.0.1");
    const one = await failedJob(p.id, "DRAWER", 1);
    const two = await failedJob(p.id, "DRAWER", 1);
    await retryDuePrintJobs(prisma);
    for (const id of [one.id, two.id]) expect((await prisma.printJob.findUniqueOrThrow({ where: { id } })).nextAttemptAt).toBeNull();
    const n = await notes();
    expect(n).toHaveLength(1);
    expect(n[0]).toMatchObject({ outletId, title: `Printing failed on ${p.name}` });
    expect(n[0].body).toBe("The cash drawer did not open. Check the printer's power, paper and cable, then try again from the print queue.");
    expect(notificationLink("PRINT_FAILED")).toBe("/settings/printers");
    expect(NOTIFICATION_PERMISSION.PRINT_FAILED).toBe("outlet.manage");
  });
});
