/**
 * V6 work item 3c against the real services (SQLite and PostgreSQL): printer-aware printing for 58 mm and 80 mm.
 * docs/v6/KOT_PRINTING_INTELLIGENCE_SPECIFICATION.md §8. The pure layout is in tests/integrations/printer-profile.test.ts.
 *  - a 58 mm and an 80 mm kitchen printer at one outlet receive the same ticket, each laid out for its own width;
 *  - a printer with double size switched off gets full-width item lines; the setting is stored and returned;
 *  - KOT-D6: at an outlet without KitchenStation records a BAR ticket is labelled BAR and reaches the BAR printer
 *    (and the printers with no station), not the KITCHEN printer;
 *  - the roll must carry the characters per line (58 mm: 24–42, 80 mm: 32–64), on create and on a width / roll change;
 *    a printer stored before 3c with an out-of-range width keeps working and can still be renamed;
 *  - the Windows page of a 58 mm printer is sized for 58 mm.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { systemContext } from "@/server/auth/context";
import type { AccessContext } from "@/server/db/scope";
import { ValidationError } from "@/server/db/scope";
import { placeOrder } from "@/server/services/orders";
import { autoPrintKots, createPrinter, updatePrinter } from "@/server/services/printing";
import { kotItemList } from "../support/kotItems";

const RUN = Date.now().toString(36);
let org: string, sys: AccessContext;
let biryani: string, coffee: string;
let seq = 0;

type PrinterInput = Parameters<typeof createPrinter>[1];

async function outlet() {
  return (await prisma.outlet.create({ data: { organizationId: org, code: `PP${RUN}${++seq}`, name: `Printer profile ${seq}`, timezone: "Asia/Kolkata" } })).id;
}
const printer = (outletId: string, name: string, extra: Partial<PrinterInput>) =>
  createPrinter(sys, { outletId, name, role: "KOT", transport: "SIMULATED", ...extra } as PrinterInput);
async function send(outletId: string, items: Array<Record<string, unknown>>) {
  const ctx = systemContext(org, [outletId]);
  const o = await placeOrder(ctx, { outletId, channel: "DINE_IN", submit: true, items } as Parameters<typeof placeOrder>[1]);
  // What the route layer runs after the commit (integrationHooks.afterKotsCreated).
  await autoPrintKots(ctx, o.id);
  return o;
}
const jobsOf = (printerId: string) => prisma.printJob.findMany({ where: { printerId, kind: "KOT" }, orderBy: { createdAt: "asc" } });
const lines = (content: string) => content.split("\n");

beforeAll(async () => {
  org = (await prisma.organization.create({ data: { name: `Printer profile ${RUN}` } })).id;
  sys = systemContext(org);
  biryani = (await prisma.menuItem.create({ data: { organizationId: org, name: "Hyderabadi Dum Biryani Special Family Pack", price: 420, taxPct: 5, station: "KITCHEN" } })).id;
  coffee = (await prisma.menuItem.create({ data: { organizationId: org, name: "Filter Coffee", price: 40, taxPct: 5, station: "BAR" } })).id;
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("one ticket, two roll widths (§8.2)", () => {
  it("a 58 mm and an 80 mm printer each get the ticket laid out for their own width", async () => {
    const at = await outlet();
    const narrow = await printer(at, "Pass 58", { width: 32 });
    const wide = await printer(at, "Pass 80", { width: 48, paperWidthMm: 80 });
    // Owner format (2026-11-19): Large print is off unless the owner turns it on.
    expect(narrow).toMatchObject({ paperWidthMm: 58, width: 32, kotDoubleSize: false });
    expect(wide).toMatchObject({ paperWidthMm: 80, width: 48 });
    await send(at, [{ menuItemId: biryani, qty: 2 }]);
    const [n] = await jobsOf(narrow.id);
    const [w] = await jobsOf(wide.id);
    expect(n.sourceId).toBe(w.sourceId); // the same ticket
    for (const l of lines(n.content)) expect(l.length, l).toBeLessThanOrEqual(32);
    for (const l of lines(w.content)) expect(l.length, l).toBeLessThanOrEqual(48);
    // Kitchen tickets use the printer's standard columns: 32 on 58 mm, at most 42 on 80 mm (profile.ts kotColumns).
    expect(lines(n.content).some((l) => l === "-".repeat(32))).toBe(true);
    expect(lines(w.content).some((l) => l === "-".repeat(42))).toBe(true);
    expect(kotItemList(n.content)).toEqual(["2 Hyderabadi Dum Biryani Special Family Pack"]);
    expect(kotItemList(w.content)).toEqual(["2 Hyderabadi Dum Biryani Special Family Pack"]);
  });

  it("double size off: full-width item lines; the setting is stored, returned and can be changed", async () => {
    const at = await outlet();
    const p = await printer(at, "Pass plain", { width: 32, kotDoubleSize: false });
    expect(p.kotDoubleSize).toBe(false);
    await send(at, [{ menuItemId: biryani, qty: 1 }]);
    const [job] = await jobsOf(p.id);
    const item = lines(job.content).find((l) => /^1x /.test(l))!;
    // Double size would allow 16 characters; normal size uses the 32 columns.
    expect(item.length).toBeGreaterThan(16);
    expect(item.length).toBeLessThanOrEqual(32);
    expect((await updatePrinter(sys, p.id, { kotDoubleSize: true })).kotDoubleSize).toBe(true);
    expect((await prisma.printer.findUniqueOrThrow({ where: { id: p.id } })).kotDoubleSize).toBe(true);
  });
});

describe("KOT-D6: tickets follow the station the send used", () => {
  it("without KitchenStation records, the BAR ticket is labelled BAR and reaches the BAR printer and the all-station printer only", async () => {
    const at = await outlet();
    expect(await prisma.kitchenStation.count({ where: { outletId: at } })).toBe(0);
    const bar = await printer(at, "Bar printer", { width: 42, station: "BAR" });
    const kitchen = await printer(at, "Kitchen printer", { width: 42, station: "KITCHEN" });
    const all = await printer(at, "Expo printer", { width: 42 });
    await send(at, [{ menuItemId: biryani, qty: 1 }, { menuItemId: coffee, qty: 2 }]);

    const barJobs = await jobsOf(bar.id);
    const kitchenJobs = await jobsOf(kitchen.id);
    const allJobs = await jobsOf(all.id);
    expect(barJobs).toHaveLength(1);
    expect(kitchenJobs).toHaveLength(1);
    expect(allJobs).toHaveLength(2);
    expect(kotItemList(barJobs[0].content)).toEqual(["2 Filter Coffee"]);
    expect(barJobs[0].content).not.toContain("Biryani");
    expect(lines(barJobs[0].content).map((l) => l.trim())).toContain("Station: BAR");
    expect(kitchenJobs[0].content).toContain("Biryani");
    expect(kitchenJobs[0].content).not.toContain("Filter Coffee");
    expect(lines(kitchenJobs[0].content).map((l) => l.trim())).toContain("Station: KITCHEN");
  });
});

describe("profile validation (§8.1)", () => {
  it("refuses characters per line the roll cannot carry, on create and on a width or roll change", async () => {
    const at = await outlet();
    await expect(printer(at, "Too wide", { width: 48, paperWidthMm: 58 })).rejects.toBeInstanceOf(ValidationError);
    await expect(printer(at, "Too narrow", { width: 24, paperWidthMm: 80 })).rejects.toBeInstanceOf(ValidationError);
    const ok = await printer(at, "Font B 58", { width: 42, paperWidthMm: 58 });
    expect(ok).toMatchObject({ paperWidthMm: 58, width: 42 });
    await expect(updatePrinter(sys, ok.id, { width: 48 })).rejects.toBeInstanceOf(ValidationError);
    await expect(updatePrinter(sys, ok.id, { paperWidthMm: 80, width: 30 })).rejects.toBeInstanceOf(ValidationError);
    expect(await updatePrinter(sys, ok.id, { paperWidthMm: 80, width: 48 })).toMatchObject({ paperWidthMm: 80, width: 48 });
  });

  it("a printer stored before 3c with an out-of-range width still prints and can be renamed", async () => {
    const at = await outlet();
    const legacy = await prisma.printer.create({ data: { organizationId: org, outletId: at, name: "Old pass", role: "KOT", transport: "SIMULATED", width: 24, paperWidthMm: 80 } });
    expect((await updatePrinter(sys, legacy.id, { name: "Old pass renamed" })).name).toBe("Old pass renamed");
    await send(at, [{ menuItemId: coffee, qty: 1 }]);
    const [job] = await jobsOf(legacy.id);
    for (const l of lines(job.content)) expect(l.length, l).toBeLessThanOrEqual(24);
  });
});

describe("the Windows page follows the profile", () => {
  it("a 58 mm Windows printer's queued page is sized for 58 mm and its characters", async () => {
    const at = await outlet();
    const before = process.env.AHAROS_DESKTOP;
    process.env.AHAROS_DESKTOP = "1";
    try {
      const p = await printer(at, "USB 58", { width: 32, transport: "WINDOWS", windowsPrinterName: "TM-T20 58", paperWidthMm: 58 });
      await send(at, [{ menuItemId: biryani, qty: 1 }]);
      const [job] = await jobsOf(p.id);
      expect(job.status).toBe("QUEUED");
      expect(job.html).toContain('data-paper="58"');
      expect(job.html).toContain('data-chars="32"');
      // A kitchen ticket is a centred block 2 mm inside each side of the 48 mm printable width (html.ts KITCHEN_INSET_MM).
      expect(job.html).toContain("width:44mm");
    } finally {
      if (before === undefined) delete process.env.AHAROS_DESKTOP;
      else process.env.AHAROS_DESKTOP = before;
    }
  });
});
