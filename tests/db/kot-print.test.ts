/**
 * V6 work item 3b against the real services (SQLite and PostgreSQL): what the kitchen printer receives.
 * docs/v6/KOT_PRINTING_INTELLIGENCE_SPECIFICATION.md §3–§7. The layout itself is tested purely in
 * tests/integrations/kot-print.test.ts.
 *  - grouping is print-only: order lines, KOT lines, the bill and the totals keep one row per order line;
 *  - every kitchen send is its own round (Kot.round), shared by its station tickets; later rounds are never folded in;
 *  - a ticket cancelled after it printed gets exactly one VOID slip per printer; one that never printed is stopped;
 *  - a cancelled ticket is never printed or retried again; a reprint is marked and creates nothing;
 *  - split and merge keep each ticket's own lines; quantities sent to the kitchen cannot be changed silently.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { systemContext } from "@/server/auth/context";
import type { AccessContext } from "@/server/db/scope";
import { placeOrder, addOrderRound, cancelOrder, fireOrderItems, updateOrderItem } from "@/server/services/orders";
import { mergeOrders, splitOrder } from "@/server/services/orderOps";
import { createKOTsForOrder, nextKotRoundTx, updateKOTStatus } from "@/server/services/kot";
import { autoPrintKots, createPrinter, printKot, printKotVoids, retryPrintJob } from "@/server/services/printing";
import { getOrderBill } from "@/server/services/bill";
import { runInTx } from "@/server/services/_workflow";
import { settleAfterCommit } from "@/server/services/afterCommit";
import { num } from "@/domain/money";
import { kotItemList, kotVoidList } from "../support/kotItems";

const RUN = Date.now().toString(36);
let org: string, sys: AccessContext;
let paneer: string, naan: string, coffee: string, biryani: string, half: string, full: string, dosa: string, ghee: string, hot: string, chai: string;
let seq = 0;

type Placed = Awaited<ReturnType<typeof placeOrder>>;

async function outlet(printers: Array<"SIMULATED" | "WINDOWS"> = ["SIMULATED"]) {
  const o = await prisma.outlet.create({ data: { organizationId: org, code: `KP${RUN}${++seq}`, name: `KOT print ${seq}`, timezone: "Asia/Kolkata" } });
  for (const transport of printers) {
    // A printer installed in Windows belongs to RESTORA Desktop (as in tests/domain/windows-printing.test.ts).
    const desktopBefore = process.env.AHAROS_DESKTOP;
    if (transport === "WINDOWS") process.env.AHAROS_DESKTOP = "1";
    try {
      await createPrinter(sys, { outletId: o.id, name: `Pass ${transport} ${seq}`, role: "KOT", transport, width: 32, ...(transport === "WINDOWS" ? { windowsPrinterName: "Kitchen TM-T82", paperWidthMm: 58 } : {}) } as Parameters<typeof createPrinter>[1]);
    } finally {
      if (desktopBefore === undefined) delete process.env.AHAROS_DESKTOP;
      else process.env.AHAROS_DESKTOP = desktopBefore;
    }
  }
  return o.id;
}
const ctxAt = (outletId: string) => systemContext(org, [outletId]);
const send = (at: string, items: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}) =>
  placeOrder(ctxAt(at), { outletId: at, channel: "DINE_IN", submit: true, items, ...extra } as Parameters<typeof placeOrder>[1]);
const kotsOf = (orderId: string) => prisma.kot.findMany({ where: { orderId }, orderBy: [{ createdAt: "asc" }, { number: "asc" }], include: { items: { include: { orderItem: { select: { station: true } } } } } });
/** A ticket's station as the send split it (by the lines' station; this test outlet has no KitchenStation records). */
const isBar = (k: Awaited<ReturnType<typeof kotsOf>>[number]) => k.items.some((i) => i.orderItem?.station === "BAR");
const jobsFor = (kotId: string) => prisma.printJob.findMany({ where: { sourceId: kotId }, orderBy: { createdAt: "asc" } });
const firstPrint = async (kotId: string) => (await prisma.printJob.findFirstOrThrow({ where: { sourceId: kotId, sourceType: "Kot", reprintOfId: null } })).content;
const flat = (s: string) => s.replace(/\s+/g, " ");

beforeAll(async () => {
  org = (await prisma.organization.create({ data: { name: `KOT print ${RUN}` } })).id;
  sys = systemContext(org);
  const item = async (name: string, price: number, station = "KITCHEN") => (await prisma.menuItem.create({ data: { organizationId: org, name: `${name}`, price, taxPct: 5, station } })).id;
  paneer = await item("Paneer Butter Masala", 260);
  naan = await item("Butter Naan", 45);
  coffee = await item("Filter Coffee", 40, "BAR");
  biryani = await item("Biryani", 220);
  half = (await prisma.menuItemVariant.create({ data: { organizationId: org, menuItemId: biryani, name: "Half", priceDelta: -80 } })).id;
  full = (await prisma.menuItemVariant.create({ data: { organizationId: org, menuItemId: biryani, name: "Full", priceDelta: 0 } })).id;
  dosa = await item("Masala Dosa", 90);
  const group = await prisma.modifierGroup.create({ data: { organizationId: org, name: "Extras", minSelect: 0, maxSelect: 2 } });
  ghee = (await prisma.modifierOption.create({ data: { organizationId: org, groupId: group.id, name: "Ghee", priceDelta: 15 } })).id;
  hot = (await prisma.modifierOption.create({ data: { organizationId: org, groupId: group.id, name: "Extra hot", priceDelta: 0 } })).id;
  await prisma.menuItemModifierGroup.create({ data: { menuItemId: dosa, groupId: group.id } });
  chai = await item("Masala Chai", 30);
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("grouping is a print view (§3, §E)", () => {
  it("1. identical lines sent together print once with the summed quantity; order lines, KOT lines, bill and totals are untouched", async () => {
    const at = await outlet();
    const o = await send(at, [{ menuItemId: paneer, qty: 2 }, { menuItemId: naan, qty: 1 }, { menuItemId: paneer, qty: 3 }, { menuItemId: naan, qty: 2 }]);
    expect(await prisma.orderItem.count({ where: { orderId: o.id } })).toBe(4);
    const [kot] = await kotsOf(o.id);
    expect(kot.items).toHaveLength(4);
    expect(await autoPrintKots(ctxAt(at), o.id)).toBe(1);
    const raw = await firstPrint(kot.id);
    const t = flat(raw);
    // Exactly the two grouped items ("5(X) Paneer ... 5(X)"), never the ungrouped 2 + 3 or 1 + 2.
    expect(kotItemList(raw)).toEqual(["5 Paneer Butter Masala", "3 Butter Naan"]);
    // A kitchen ticket shows quantities only: no price, rate or amount of the priced menu items.
    expect(raw).not.toMatch(/Rs\.?\s*\d|₹|\d+\.\d{2}|GRAND TOTAL|Subtotal/i); // "Total Items / Total Qty" are counts, not money
    // Nothing else changed: the rows, the bill (one line per order line) and the money.
    expect(await prisma.kotItem.count({ where: { kotId: kot.id } })).toBe(4);
    const bill = await getOrderBill(prisma, ctxAt(at), o.id);
    expect(bill.lines).toHaveLength(4);
    expect(num(bill.subtotal)).toBe(5 * 260 + 3 * 45);
  });

  it("2–4. different variants, modifiers (as a set) and notes stay separate; identical ones group", async () => {
    const at = await outlet();
    const o = await send(at, [
      { menuItemId: biryani, variantId: half, qty: 1 },
      { menuItemId: biryani, variantId: full, qty: 1 },
      { menuItemId: biryani, variantId: half, qty: 1 },
      { menuItemId: dosa, modifierOptionIds: [ghee, hot], qty: 1 },
      { menuItemId: dosa, modifierOptionIds: [hot, ghee], qty: 1 },
      { menuItemId: dosa, qty: 1 },
      { menuItemId: chai, notes: "less sugar", qty: 1 },
      { menuItemId: chai, notes: "less sugar", qty: 1 },
      { menuItemId: chai, notes: "no sugar", qty: 1 },
    ]);
    const [kot] = await kotsOf(o.id);
    await autoPrintKots(ctxAt(at), o.id);
    const raw = await firstPrint(kot.id);
    const t = flat(raw);
    expect(kotItemList(raw)).toEqual(expect.arrayContaining(["2 Biryani (Half)", "1 Biryani (Full)", "2 Masala Dosa", "1 Masala Dosa"]));
    expect(t).toMatch(/2x Masala Dosa >> EXTRAS: (GHEE|EXTRA HOT) >> EXTRAS: (GHEE|EXTRA HOT)/);
    expect(t).toMatch(/1x Masala Dosa(?! >>)/); // the plain one: no add-ons under it
    expect(t).toMatch(/2x Masala Chai >> LESS SUGAR/);
    expect(t).toMatch(/1x Masala Chai >> NO SUGAR/);
  });
});

describe("rounds (§4: B, never folded into an issued ticket)", () => {
  it("5. a later send is a new ticket per station with the next round, its own quantities and the earlier ticket named; the first stays as issued", async () => {
    const at = await outlet();
    const ctx = ctxAt(at);
    const o = await send(at, [{ menuItemId: paneer, qty: 2 }, { menuItemId: coffee, qty: 1 }]);
    await autoPrintKots(ctx, o.id);
    const r1 = await kotsOf(o.id);
    expect(r1.map((k) => k.round)).toEqual([1, 1]); // two stations, one send
    const firstKitchen = r1.find((k) => !isBar(k))!;
    const before = await firstPrint(firstKitchen.id);

    await addOrderRound(ctx, o.id, { items: [{ menuItemId: paneer, qty: 3 }, { menuItemId: coffee, qty: 2 }] });
    await addOrderRound(ctx, o.id, { items: [{ menuItemId: paneer, qty: 1 }] });
    await autoPrintKots(ctx, o.id);
    const all = await kotsOf(o.id);
    expect(all.map((k) => k.round)).toEqual([1, 1, 2, 2, 3]);
    const kitchen = all.filter((k) => !isBar(k));
    expect(kitchen.map((k) => k.items.map((i) => num(i.qty)))).toEqual([[2], [3], [1]]); // quantities per round, never summed across
    const secondRaw = await firstPrint(kitchen[1].id);
    const second = flat(secondRaw);
    expect(second).toContain(`ADD-ON (round 2) - earlier KOT ${kitchen[0].number}`);
    expect(kotItemList(secondRaw)).toEqual(["3 Paneer Butter Masala"]);
    expect(second).not.toContain("x5");
    const third = flat(await firstPrint(kitchen[2].id));
    expect(third).toContain(`ADD-ON (round 3) - earlier KOT ${kitchen[0].number}, ${kitchen[1].number}`);
    expect(flat(await firstPrint(firstKitchen.id))).toBe(flat(before));
    expect(flat(before)).not.toContain("ADD-ON"); // a first round carries no marker
    // The bar's own add-on names only the bar's earlier ticket.
    const bar = all.filter(isBar);
    expect(flat(await firstPrint(bar[1].id))).toContain(`earlier KOT ${bar[0].number}`);
  });

  it("a send that rolls back takes no round; the next send gets the next round", async () => {
    const at = await outlet([]);
    const ctx = ctxAt(at);
    const o = await send(at, [{ menuItemId: paneer, qty: 1 }]);
    await addOrderRound(ctx, o.id, { items: [{ menuItemId: naan, qty: 1 }], fire: false }); // on the order, not yet sent
    await expect(runInTx(prisma, async (tx) => {
      await createKOTsForOrder(tx, ctx, o.id);
      throw new Error("printer exploded");
    })).rejects.toThrow("printer exploded");
    expect((await kotsOf(o.id)).map((k) => k.round)).toEqual([1]);
    await fireOrderItems(ctx, o.id);
    expect((await kotsOf(o.id)).map((k) => k.round)).toEqual([1, 2]);
  });

  it("legacy tickets (no round) still print, by their position; the next send on such an order is an add-on", async () => {
    const at = await outlet();
    const ctx = ctxAt(at);
    const o = await send(at, [{ menuItemId: paneer, qty: 1 }]);
    await addOrderRound(ctx, o.id, { items: [{ menuItemId: naan, qty: 1 }] });
    await prisma.kot.updateMany({ where: { orderId: o.id }, data: { round: null } });
    const legacy = await kotsOf(o.id);
    const [j1] = await printKot(ctx, legacy[0].id);
    const [j2] = await printKot(ctx, legacy[1].id);
    expect(flat((await prisma.printJob.findUniqueOrThrow({ where: { id: j1.id } })).content)).not.toContain("ADD-ON");
    expect(flat((await prisma.printJob.findUniqueOrThrow({ where: { id: j2.id } })).content)).toContain(`ADD-ON (round 2) - earlier KOT ${legacy[0].number}`);
    expect(await runInTx(prisma, (tx) => nextKotRoundTx(tx, o.id))).toBe(2);
    await addOrderRound(ctx, o.id, { items: [{ menuItemId: chai, qty: 1 }] });
    expect((await kotsOf(o.id)).at(-1)!.round).toBe(2);
  });
});

describe("cancellation, modification, reprint (§5: C)", () => {
  it("6. a ticket cancelled at the KDS after it printed gets exactly one VOID slip; repeating the call prints nothing more", async () => {
    const at = await outlet();
    const ctx = ctxAt(at);
    const o = await send(at, [{ menuItemId: paneer, qty: 2 }, { menuItemId: paneer, qty: 1 }]);
    await autoPrintKots(ctx, o.id);
    const [kot] = await kotsOf(o.id);
    await updateKOTStatus(ctx, kot.id, "CANCELLED");
    await settleAfterCommit();
    const voids = (await jobsFor(kot.id)).filter((j) => j.sourceType === "KotVoid");
    expect(voids).toHaveLength(1);
    const v = flat(voids[0].content);
    expect(v).toContain("*** VOID ***");
    expect(v).toContain(`KOT #: ${kot.number}`);
    expect(kotVoidList(voids[0].content)).toEqual(["3 Paneer Butter Masala"]);
    expect(v).toContain("DO NOT PREPARE");
    expect(await printKotVoids(ctx, o.id)).toBe(0);
    expect((await jobsFor(kot.id)).filter((j) => j.sourceType === "KotVoid")).toHaveLength(1);
  });

  it("6b. cancelling the order voids every printed live ticket; READY food is left alone; a ticket that never printed gets no VOID", async () => {
    const at = await outlet();
    const ctx = ctxAt(at);
    const o = await send(at, [{ menuItemId: paneer, qty: 1 }, { menuItemId: coffee, qty: 1 }]);
    await autoPrintKots(ctx, o.id);
    const [k1, k2] = await kotsOf(o.id);
    for (const s of ["ACCEPTED", "PREPARING", "READY"] as const) await updateKOTStatus(ctx, k2.id, s);
    await cancelOrder(ctx, o.id, "Guest left");
    await settleAfterCommit();
    expect((await jobsFor(k1.id)).filter((j) => j.sourceType === "KotVoid")).toHaveLength(1);
    expect((await jobsFor(k2.id)).filter((j) => j.sourceType === "KotVoid")).toHaveLength(0);

    const quiet = await outlet([]);
    const q = await send(quiet, [{ menuItemId: paneer, qty: 1 }]);
    await cancelOrder(ctxAt(quiet), q.id, "Guest left");
    await settleAfterCommit();
    expect(await prisma.printJob.count({ where: { outletId: quiet } })).toBe(0);
  });

  it("6c. a ticket still waiting for a Windows printer is stopped instead (no VOID); a cancelled ticket is never printed or retried again", async () => {
    const at = await outlet(["WINDOWS"]);
    const ctx = ctxAt(at);
    const o = await send(at, [{ menuItemId: paneer, qty: 1 }]);
    await autoPrintKots(ctx, o.id);
    const [kot] = await kotsOf(o.id);
    const [queued] = await jobsFor(kot.id);
    expect(queued.status).toBe("QUEUED");
    await updateKOTStatus(ctx, kot.id, "CANCELLED");
    await settleAfterCommit();
    const jobs = await jobsFor(kot.id);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ status: "FAILED", lastError: "Ticket cancelled before it printed", nextAttemptAt: null });
    await expect(retryPrintJob(ctx, queued.id)).rejects.toThrow(/cancelled/);
    await expect(printKot(ctx, kot.id)).rejects.toThrow(/cancelled/);
    await expect(printKot(ctx, kot.id, { reprint: true, reason: "Lost" })).rejects.toThrow(/cancelled/);
  });

  it("7. the quantity of a line the kitchen already has cannot be changed (void the ticket instead)", async () => {
    const at = await outlet([]);
    const o = await send(at, [{ menuItemId: paneer, qty: 2 }]);
    const line = await prisma.orderItem.findFirstOrThrow({ where: { orderId: o.id } });
    await expect(updateOrderItem(ctxAt(at), line.id, { qty: 1 })).rejects.toThrow(/already sent to the kitchen/);
    expect(num((await prisma.orderItem.findUniqueOrThrow({ where: { id: line.id } })).qty)).toBe(2);
  });

  it("8. a reprint is marked, needs a reason, and creates no ticket, line, number or quantity; a repeated first print is a duplicate", async () => {
    const at = await outlet();
    const ctx = ctxAt(at);
    const o = await send(at, [{ menuItemId: paneer, qty: 2 }, { menuItemId: paneer, qty: 3 }]);
    await autoPrintKots(ctx, o.id);
    const [kot] = await kotsOf(o.id);
    const counts = async () => [await prisma.kot.count({ where: { outletId: at } }), await prisma.kotItem.count({ where: { kot: { outletId: at } } }), (await prisma.kot.aggregate({ where: { outletId: at }, _max: { number: true } }))._max.number];
    const before = await counts();
    expect((await printKot(ctx, kot.id))[0]).toMatchObject({ duplicate: true });
    const [r] = await printKot(ctx, kot.id, { reprint: true, reason: "Ticket smudged" });
    const contentRaw = (await prisma.printJob.findUniqueOrThrow({ where: { id: r.id } })).content;
    const content = flat(contentRaw);
    expect(content).toMatch(/^\*\*\* REPRINT \*\*\* Reprinted /);
    expect(kotItemList(contentRaw)).toEqual(["5 Paneer Butter Masala"]);
    expect(await counts()).toEqual(before);
  });
});

describe("split and merge keep each ticket's own lines (C)", () => {
  it("9. a split moves its lines to a twin ticket with the same round; each ticket prints only its own lines", async () => {
    const at = await outlet();
    const ctx = ctxAt(at);
    const o = await send(at, [{ menuItemId: paneer, qty: 2 }, { menuItemId: naan, qty: 3 }]);
    const naanLine = await prisma.orderItem.findFirstOrThrow({ where: { orderId: o.id, menuItemId: naan } });
    const split = await splitOrder(ctx, o.id, { lines: [{ orderItemId: naanLine.id, qty: 1 }] }, `split-${RUN}`);
    const [orig] = await kotsOf(o.id);
    const [twin] = await kotsOf(split.order.id);
    expect(twin.round).toBe(orig.round);
    const [jo] = await printKot(ctx, orig.id);
    const [jt] = await printKot(ctx, twin.id);
    const to = (await prisma.printJob.findUniqueOrThrow({ where: { id: jo.id } })).content;
    const tt = (await prisma.printJob.findUniqueOrThrow({ where: { id: jt.id } })).content;
    expect(kotItemList(to)).toEqual(["2 Paneer Butter Masala", "2 Butter Naan"]);
    expect(kotItemList(tt)).toEqual(["1 Butter Naan"]);
    expect(tt).not.toContain("Paneer");
  });

  it("10. merging orders moves tickets with their lines and prints nothing by itself", async () => {
    const at = await outlet();
    const ctx = ctxAt(at);
    const a: Placed = await send(at, [{ menuItemId: paneer, qty: 1 }]);
    const b: Placed = await send(at, [{ menuItemId: naan, qty: 2 }]);
    await autoPrintKots(ctx, a.id);
    await autoPrintKots(ctx, b.id);
    const jobs = await prisma.printJob.count({ where: { outletId: at } });
    const [bKot] = await kotsOf(b.id);
    await mergeOrders(ctx, a.id, { fromOrderId: b.id });
    await settleAfterCommit();
    expect(await prisma.printJob.count({ where: { outletId: at } })).toBe(jobs);
    const moved = await prisma.kot.findUniqueOrThrow({ where: { id: bKot.id } });
    expect(moved.orderId).toBe(a.id);
    const [r] = await printKot(ctx, bKot.id, { reprint: true, reason: "Merged table" });
    const tRaw = (await prisma.printJob.findUniqueOrThrow({ where: { id: r.id } })).content;
    const t = flat(tRaw);
    expect(kotItemList(tRaw)).toEqual(["2 Butter Naan"]);
    expect(t).not.toContain("Paneer");
  });
});

describe("identifiers (17)", () => {
  it("the printed ticket carries the token, the channel when there is no table, the KOT number and the time", async () => {
    const at = await outlet();
    const o = await send(at, [{ menuItemId: paneer, qty: 1 }], { channel: "TAKEAWAY" });
    await autoPrintKots(ctxAt(at), o.id);
    const [kot] = await kotsOf(o.id);
    const token = (await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).token!;
    const t = flat(await firstPrint(kot.id));
    // Owner sample 2026-11-22: the channel in the banner, the token in its box, then KOT #, date and time.
    expect(t).toMatch(/^\s*TAKEAWAY /);
    expect(t).toContain(/^\d+$/.test(token) ? `TOKEN #${token}` : `TOKEN ${token}`);
    expect(t).toContain(`KOT #: ${kot.number}`);
    expect(t).toMatch(/Date: \d{2}\/\d{2}\/\d{4} \d{2}:\d{2} [AP]M/);
  });
});
