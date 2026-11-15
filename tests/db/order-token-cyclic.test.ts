/**
 * Cyclic customer tokens (ORDER_TOKEN_NUMBERING_SPECIFICATION.md §8) against the real services:
 *  - daily stays the default; switching on cyclic mode defaults to 1–30; one cycle per outlet shared by every channel;
 *  - early release never resets the cursor; wraparound; held numbers are skipped; a full range refuses the
 *    confirmation (409) without creating anything or moving the cursor;
 *  - release: paid AND every ticket served / cancelled; cancel; refund; split bills share one number until both are
 *    done; merge hands the number on or releases it; manager release; settled-order sweep; day-close sweep;
 *  - a released order that sends more food holds a number again (its own when free, else the next one);
 *  - range changes while numbers are held (shrink needs confirmation and keeps them); daily ⇄ cyclic switches;
 *  - idempotent replays and concurrent confirmations never duplicate a held number.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { systemContext } from "@/server/auth/context";
import { ConflictError, type AccessContext } from "@/server/db/scope";
import { runInTx } from "@/server/services/_workflow";
import { placeOrder, addOrderRound, cancelOrder, submitOrder } from "@/server/services/orders";
import { mergeOrders, splitOrder } from "@/server/services/orderOps";
import { createPayment, verifyPayment, refundPayment } from "@/server/services/payment";
import { updateKOTStatus } from "@/server/services/kot";
import { getOrderBill } from "@/server/services/bill";
import { createOutlet } from "@/server/services/masterData";
import { getTokenSettings, releaseIfCompleteTx, releaseOrderToken, releaseOrderTokenTx, releaseSettledTokens, releaseSettledTokensTx, updateTokenSettings } from "@/server/services/orderToken";
import { num } from "@/domain/money";

const RUN = Date.now().toString(36);
let org: string, dish: string, drink: string;
let sys: AccessContext;
let seq = 0;

async function outlet(range?: { min: number; max: number }) {
  const o = await createOutlet(sys, { code: `CY${RUN}${++seq}`, name: `Cyc ${seq}`, timezone: "Asia/Kolkata" } as Parameters<typeof createOutlet>[1]);
  if (range) await updateTokenSettings(sys, o.id, { mode: "CYCLIC", ...range });
  return o.id;
}
const ctxAt = (at: string) => systemContext(org, [at]);
const send = (at: string, extra: Record<string, unknown> = {}) =>
  placeOrder(ctxAt(at), { outletId: at, channel: "TAKEAWAY", submit: true, items: [{ menuItemId: dish, qty: 1 }], ...extra } as Parameters<typeof placeOrder>[1]);
const tokenOf = (id: string) => prisma.order.findUniqueOrThrow({ where: { id }, select: { token: true, tokenNo: true, activeTokenId: true, tokenReleasedAt: true } });
const held = async (at: string) => (await prisma.activeToken.findMany({ where: { outletId: at }, orderBy: { number: "asc" } })).map((r) => r.number);
const cursor = async (at: string) => (await prisma.invoiceSequence.findUnique({ where: { outletId_fiscalYear_kind: { outletId: at, fiscalYear: "ALL", kind: "ORDER_TOKEN_CYCLE" } } }))?.lastNumber ?? null;

async function payInFull(at: string, orderId: string) {
  const o = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
  const p = await createPayment(ctxAt(at), orderId, { method: "CASH", amount: num(o.total) } as Parameters<typeof createPayment>[2]);
  await verifyPayment(ctxAt(at), p.id);
  return p.id;
}
async function serveAll(at: string, orderId: string) {
  for (const k of await prisma.kot.findMany({ where: { orderId } })) for (const s of ["ACCEPTED", "PREPARING", "READY", "SERVED"] as const) await updateKOTStatus(ctxAt(at), k.id, s);
}

beforeAll(async () => {
  org = (await prisma.organization.create({ data: { name: `Cyclic ${RUN}` } })).id;
  dish = (await prisma.menuItem.create({ data: { organizationId: org, name: `Dosa ${RUN}`, price: 90, taxPct: 5, station: "KITCHEN" } })).id;
  drink = (await prisma.menuItem.create({ data: { organizationId: org, name: `Lassi ${RUN}`, price: 50, taxPct: 5, station: "BAR" } })).id;
  sys = systemContext(org);
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("settings", () => {
  it("cyclic 1–30 is the default: a new outlet holds token 1 on its first send; daily is a setting", async () => {
    const at = await outlet();
    expect(await getTokenSettings(prisma, sys, at)).toMatchObject({ mode: "CYCLIC", range: { min: 1, max: 30 }, next: 1 });
    const a = await send(at);
    expect(await tokenOf(a.id)).toMatchObject({ tokenNo: 1 });
    expect((await tokenOf(a.id)).activeTokenId).not.toBeNull();
    expect((await updateTokenSettings(sys, at, { mode: "DAILY" })).mode).toBe("DAILY");
  });

  it("refuses an invalid range and a range for daily mode; needs outlet.manage", async () => {
    const at = await outlet();
    await expect(updateTokenSettings(sys, at, { mode: "CYCLIC", min: 10, max: 5 })).rejects.toThrow(/greater/);
    await expect(updateTokenSettings(sys, at, { mode: "CYCLIC", min: 1, max: 1000 })).rejects.toThrow(/999/);
    await expect(updateTokenSettings(sys, at, { mode: "DAILY", min: 1, max: 20 })).rejects.toThrow(/no range/);
    const cashier: AccessContext = { userId: `u-c-${RUN}`, organizationId: org, outletIds: [at], roles: ["CASHIER"], outletRoles: { [at]: ["CASHIER"] }, orgRoles: [], isOrgWide: false, isSuperAdmin: false };
    await expect(updateTokenSettings(cashier, at, { mode: "CYCLIC", min: 1, max: 20 })).rejects.toThrow();
  });
});

describe("allocation", () => {
  it("every channel draws from one cycle per outlet: takeaway, dine-in, a captain round, a counter-only sale", async () => {
    const at = await outlet({ min: 1, max: 20 });
    const ctx = ctxAt(at);
    const takeaway = await send(at);
    const dineIn = await send(at, { channel: "DINE_IN" });
    const held1 = await placeOrder(ctx, { outletId: at, channel: "TAKEAWAY", hold: true, items: [{ menuItemId: dish, qty: 1 }] } as Parameters<typeof placeOrder>[1]);
    expect((await tokenOf(held1.id)).tokenNo).toBeNull(); // a held bill has no token yet
    await addOrderRound(ctx, held1.id, { items: [{ menuItemId: drink, qty: 1 }] });
    const counter = await placeOrder(ctx, { outletId: at, channel: "TAKEAWAY", hold: true, items: [{ menuItemId: dish, qty: 1 }] } as Parameters<typeof placeOrder>[1]);
    await payInFull(at, counter.id); // settled without a kitchen ticket: issued and immediately over
    expect([(await tokenOf(takeaway.id)).tokenNo, (await tokenOf(dineIn.id)).tokenNo, (await tokenOf(held1.id)).tokenNo, (await tokenOf(counter.id)).tokenNo]).toEqual([1, 2, 3, 4]);
    expect(await held(at)).toEqual([1, 2, 3]);
    expect((await tokenOf(counter.id)).tokenReleasedAt).not.toBeNull();
    // Another outlet has its own cycle.
    const other = await outlet({ min: 1, max: 20 });
    expect((await tokenOf((await send(other)).id)).tokenNo).toBe(1);
  });

  it("early release never resets the cursor; wraparound skips held numbers; the label keeps the prefix", async () => {
    const at = await outlet({ min: 1, max: 5 });
    await prisma.outlet.update({ where: { id: at }, data: { tokenPrefix: "T" } });
    const o = [await send(at), await send(at), await send(at)];
    await cancelOrder(ctxAt(at), o[0].id, "Guest left"); // 1 free early
    const d = await send(at);
    expect((await tokenOf(d.id)).token).toBe("T4"); // not T1
    const e = await send(at);
    expect((await tokenOf(e.id)).tokenNo).toBe(5);
    expect((await tokenOf((await send(at)).id)).tokenNo).toBe(1); // wrapped to the freed 1
    await cancelOrder(ctxAt(at), o[2].id, "Guest left"); // 3 free; 2 still held
    expect((await tokenOf((await send(at)).id)).tokenNo).toBe(3); // 2 skipped
    expect((await tokenOf(o[0].id)).token).toBe("T1"); // the cancelled order keeps its label
  });

  it("a full range refuses the confirmation: 409, nothing created, the cursor unchanged; a held bill stays held", async () => {
    const at = await outlet({ min: 1, max: 3 });
    for (let i = 0; i < 3; i++) await send(at);
    const before = { orders: await prisma.order.count({ where: { outletId: at } }), cursor: await cursor(at) };
    await expect(send(at)).rejects.toBeInstanceOf(ConflictError);
    await expect(send(at)).rejects.toThrow(/All customer tokens 1–3 are in use/);
    expect(await prisma.order.count({ where: { outletId: at } })).toBe(before.orders);
    expect(await cursor(at)).toBe(before.cursor);
    const waiting = await placeOrder(ctxAt(at), { outletId: at, channel: "TAKEAWAY", hold: true, items: [{ menuItemId: dish, qty: 1 }] } as Parameters<typeof placeOrder>[1]);
    await expect(submitOrder(ctxAt(at), waiting.id)).rejects.toBeInstanceOf(ConflictError);
    expect(await prisma.order.findUniqueOrThrow({ where: { id: waiting.id }, select: { status: true, tokenNo: true } })).toEqual({ status: "OPEN", tokenNo: null });
    expect(await prisma.kot.count({ where: { orderId: waiting.id } })).toBe(0);
    expect(await held(at)).toEqual([1, 2, 3]);
  });

  it("an idempotent replay returns the same order and token and holds one number", async () => {
    const at = await outlet({ min: 1, max: 10 });
    const key = `cyc-idem-${RUN}`;
    const a = await send(at, { idempotencyKey: key });
    const b = await send(at, { idempotencyKey: key });
    expect(b.id).toBe(a.id);
    expect(await held(at)).toEqual([1]);
  });

  it("concurrent confirmations never share a held number; a full range under load refuses the extra ones", async () => {
    const at = await outlet({ min: 1, max: 50 });
    const res = await Promise.allSettled(Array.from({ length: 20 }, () => send(at)));
    const ok = res.filter((r) => r.status === "fulfilled") as PromiseFulfilledResult<Awaited<ReturnType<typeof send>>>[];
    const numbers = await Promise.all(ok.map(async (r) => (await tokenOf(r.value.id)).tokenNo));
    expect(new Set(numbers).size).toBe(numbers.length);
    expect((await held(at)).length).toBe(numbers.length);
    expect(numbers.length).toBeGreaterThanOrEqual(18); // PostgreSQL may refuse a serialization-retry casualty (503), never duplicate

    const small = await outlet({ min: 1, max: 5 });
    const burst = await Promise.allSettled(Array.from({ length: 8 }, () => send(small)));
    const won = burst.filter((r) => r.status === "fulfilled") as PromiseFulfilledResult<Awaited<ReturnType<typeof send>>>[];
    expect(won.length).toBeLessThanOrEqual(5);
    const got = await Promise.all(won.map(async (r) => (await tokenOf(r.value.id)).tokenNo));
    expect(new Set(got).size).toBe(got.length);
    for (const r of burst.filter((x) => x.status === "rejected") as PromiseRejectedResult[]) expect(r.reason).toBeInstanceOf(ConflictError);
  });
});

describe("release lifecycle", () => {
  it("paid with a ticket still cooking keeps the token; serving the last ticket frees it; served but unpaid keeps it", async () => {
    const at = await outlet({ min: 1, max: 10 });
    const a = await send(at);
    await payInFull(at, a.id);
    expect((await tokenOf(a.id)).activeTokenId).not.toBeNull(); // payment ≠ food handed over
    await serveAll(at, a.id);
    expect((await tokenOf(a.id)).activeTokenId).toBeNull();
    expect(await held(at)).toEqual([]);

    const b = await send(at);
    await serveAll(at, b.id);
    expect((await tokenOf(b.id)).activeTokenId).not.toBeNull(); // eating, not paid
    await payInFull(at, b.id);
    expect((await tokenOf(b.id)).activeTokenId).toBeNull();
    // The receipt keeps the token as issued after the release.
    const bill = await getOrderBill(prisma, ctxAt(at), b.id);
    expect(bill.token).toBe("2");
  });

  it("a refund frees the token of a paid order whose food never went out", async () => {
    const at = await outlet({ min: 1, max: 10 });
    const a = await send(at);
    const pay = await payInFull(at, a.id);
    expect(await held(at)).toEqual([1]);
    const o = await prisma.order.findUniqueOrThrow({ where: { id: a.id } });
    await refundPayment(ctxAt(at), pay, { amount: num(o.total), reason: "Kitchen closed", idempotencyKey: `cyc-ref-${RUN}` } as Parameters<typeof refundPayment>[2]);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: a.id } })).status).toBe("REFUNDED");
    expect(await held(at)).toEqual([]);
  });

  it("split bills share one held number; it is free only when both are done", async () => {
    const at = await outlet({ min: 1, max: 10 });
    const ctx = ctxAt(at);
    const o = await placeOrder(ctx, { outletId: at, channel: "TAKEAWAY", submit: true, items: [{ menuItemId: dish, qty: 1 }, { menuItemId: drink, qty: 1 }] } as Parameters<typeof placeOrder>[1]);
    const line = (await prisma.orderItem.findFirstOrThrow({ where: { orderId: o.id, menuItemId: drink } })).id;
    const split = await splitOrder(ctx, o.id, { lines: [{ orderItemId: line }] }, `cyc-split-${RUN}`);
    const [p, c] = [await tokenOf(o.id), await tokenOf(split.order.id)];
    expect(c.tokenNo).toBe(p.tokenNo);
    expect(c.activeTokenId).toBe(p.activeTokenId);
    expect(await held(at)).toEqual([1]);
    await cancelOrder(ctx, split.order.id, "Guest changed mind");
    expect(await held(at)).toEqual([1]); // the other bill still holds it
    await cancelOrder(ctx, o.id, "Guest left");
    expect(await held(at)).toEqual([]);
  });

  it("merge: a held bill absorbing a sent order takes its number; two numbered orders keep the target's and free the other", async () => {
    const at = await outlet({ min: 1, max: 10 });
    const ctx = ctxAt(at);
    const target = await placeOrder(ctx, { outletId: at, channel: "TAKEAWAY", items: [{ menuItemId: dish, qty: 1 }] } as Parameters<typeof placeOrder>[1]);
    const sent = await send(at);
    const sentToken = await tokenOf(sent.id);
    await mergeOrders(ctx, target.id, { fromOrderId: sent.id });
    expect(await tokenOf(target.id)).toMatchObject({ tokenNo: sentToken.tokenNo, activeTokenId: sentToken.activeTokenId });
    expect(await held(at)).toEqual([1]);

    const a = await send(at); // 2
    const b = await send(at); // 3
    await mergeOrders(ctx, a.id, { fromOrderId: b.id });
    expect(await held(at)).toEqual([1, 2]);
    expect((await tokenOf(a.id)).tokenNo).toBe(2);
  });

  it("manager release frees a number at once (audited); release twice is refused; the order keeps its label", async () => {
    const at = await outlet({ min: 1, max: 10 });
    const a = await send(at);
    const r = await releaseOrderToken(ctxAt(at), a.id, { reason: "guest collected, ticket not bumped" });
    expect(r.released).toBe("1");
    expect(await held(at)).toEqual([]);
    expect((await tokenOf(a.id)).token).toBe("1");
    await expect(releaseOrderToken(ctxAt(at), a.id)).rejects.toThrow(/not held/);
    const audit = await prisma.auditLog.findFirst({ where: { entityType: "Order", entityId: a.id, after: { contains: "tokenReleased" } } });
    expect(audit).not.toBeNull();
  });

  it("settled-order sweep and the day-close sweep free stale numbers only of settled orders up to that day", async () => {
    const at = await outlet({ min: 1, max: 10 });
    const paid = await send(at);
    await payInFull(at, paid.id); // kitchen never bumps the ticket: still held
    const live = await send(at);
    expect(await held(at)).toEqual([1, 2]);
    // Day close of an earlier day releases nothing issued after it.
    expect(await runInTx(prisma, (tx) => releaseSettledTokensTx(tx, sys, at, "day closed", "2000-01-01"))).toEqual([]);
    const today = (await prisma.order.findUniqueOrThrow({ where: { id: paid.id }, select: { tokenDate: true } })).tokenDate!;
    expect(await runInTx(prisma, (tx) => releaseSettledTokensTx(tx, sys, at, "day closed", today))).toEqual(["1"]);
    expect(await held(at)).toEqual([2]); // the live order keeps its token
    await cancelOrder(ctxAt(at), live.id, "test");
    const again = await send(at);
    await payInFull(at, again.id);
    expect((await releaseSettledTokens(sys, at)).released).toEqual(["3"]);
    expect(await held(at)).toEqual([]);
  });

  it("a released order that sends more food holds a number again: its own when free, else the next one", async () => {
    const at = await outlet({ min: 1, max: 3 });
    const ctx = ctxAt(at);
    const a = await send(at); // 1
    await releaseOrderToken(ctx, a.id);
    await addOrderRound(ctx, a.id, { items: [{ menuItemId: drink, qty: 1 }] });
    expect(await tokenOf(a.id)).toMatchObject({ tokenNo: 1, tokenReleasedAt: null });
    expect(await held(at)).toEqual([1]);

    await releaseOrderToken(ctx, a.id); // 1 free again
    const b = await send(at); // 2
    const c = await send(at); // 3
    const d = await send(at); // wraps to the free 1
    expect((await tokenOf(d.id)).tokenNo).toBe(1);
    await cancelOrder(ctx, b.id, "test"); // 2 free
    await addOrderRound(ctx, a.id, { items: [{ menuItemId: drink, qty: 1 }] });
    expect((await tokenOf(a.id)).tokenNo).toBe(2); // its 1 is held by d: the next free one, never a duplicate
    expect(await held(at)).toEqual([1, 2, 3]);
    expect((await tokenOf(c.id)).tokenNo).toBe(3);
  });
});

describe("restaurant isolation", () => {
  it("another restaurant can neither read, change nor release this outlet's tokens; nothing changes", async () => {
    const at = await outlet({ min: 1, max: 10 });
    const a = await send(at);
    const otherOrg = (await prisma.organization.create({ data: { name: `Cyclic other ${RUN}` } })).id;
    const otherOutlet = (await prisma.outlet.create({ data: { organizationId: otherOrg, code: `CX${RUN}`, name: "Other" } })).id;
    const foreign = systemContext(otherOrg, [otherOutlet]);
    const foreignAdmin = systemContext(otherOrg); // organization-wide in its own restaurant only

    await expect(getTokenSettings(prisma, foreignAdmin, at)).rejects.toThrow();
    await expect(updateTokenSettings(foreignAdmin, at, { mode: "CYCLIC", min: 1, max: 2, confirmShrink: true })).rejects.toThrow();
    await expect(releaseSettledTokens(foreignAdmin, at)).rejects.toThrow();
    await expect(releaseOrderToken(foreignAdmin, a.id)).rejects.toThrow(/not found/i);
    await expect(releaseOrderToken(foreign, a.id)).rejects.toThrow(/not found/i);
    // The service-level hooks, called with a foreign context, find nothing to release.
    expect(await runInTx(prisma, (tx) => releaseOrderTokenTx(tx, foreignAdmin, a.id, "attack"))).toBe(false);
    expect(await runInTx(prisma, (tx) => releaseIfCompleteTx(tx, foreignAdmin, a.id))).toBe(false);
    expect(await runInTx(prisma, (tx) => releaseSettledTokensTx(tx, foreignAdmin, at, "attack"))).toEqual([]);

    expect(await held(at)).toEqual([1]);
    expect(await prisma.outlet.findUniqueOrThrow({ where: { id: at }, select: { tokenRangeMin: true, tokenRangeMax: true } })).toEqual({ tokenRangeMin: 1, tokenRangeMax: 10 });
    expect((await tokenOf(a.id)).tokenReleasedAt).toBeNull();
  });

  it("two restaurants' cycles are independent: the same number is held in both at once", async () => {
    const at = await outlet({ min: 1, max: 5 });
    const otherOrg = (await prisma.organization.create({ data: { name: `Cyclic other2 ${RUN}` } })).id;
    const otherDish = (await prisma.menuItem.create({ data: { organizationId: otherOrg, name: `Other dosa ${RUN}`, price: 90, taxPct: 5, station: "KITCHEN" } })).id;
    const other = (await prisma.outlet.create({ data: { organizationId: otherOrg, code: `CY2${RUN}`, name: "Other2" } })).id;
    const mine = await send(at);
    const theirs = await placeOrder(systemContext(otherOrg, [other]), { outletId: other, channel: "TAKEAWAY", submit: true, items: [{ menuItemId: otherDish, qty: 1 }] } as Parameters<typeof placeOrder>[1]);
    expect((await tokenOf(mine.id)).tokenNo).toBe(1);
    expect((await tokenOf(theirs.id)).tokenNo).toBe(1);
    expect(await prisma.activeToken.count({ where: { number: 1, outletId: { in: [at, other] } } })).toBe(2);
    expect((await prisma.activeToken.findFirstOrThrow({ where: { outletId: other } })).organizationId).toBe(otherOrg);
  });
});

describe("configuration changes while tokens are held", () => {
  it("shrinking below held numbers needs confirmation, keeps them held, never reissues them, restarts the loop at min", async () => {
    const at = await outlet({ min: 20, max: 30 });
    for (let i = 0; i < 6; i++) await send(at); // 20..25
    expect(await held(at)).toEqual([20, 21, 22, 23, 24, 25]);
    await expect(updateTokenSettings(sys, at, { mode: "CYCLIC", min: 1, max: 20 })).rejects.toThrow(/21, 22, 23, 24, 25 are in use outside 1–20/);
    expect((await prisma.outlet.findUniqueOrThrow({ where: { id: at } })).tokenRangeMax).toBe(30); // unchanged
    await updateTokenSettings(sys, at, { mode: "CYCLIC", min: 1, max: 20, confirmShrink: true });
    expect(await held(at)).toEqual([20, 21, 22, 23, 24, 25]); // nothing released
    const next = [];
    for (let i = 0; i < 4; i++) next.push((await tokenOf((await send(at)).id)).tokenNo);
    expect(next).toEqual([1, 2, 3, 4]);
    expect((await getTokenSettings(prisma, sys, at)).next).toBe(5);
  });

  it("widening the range keeps the cursor", async () => {
    const at = await outlet({ min: 1, max: 5 });
    for (let i = 0; i < 3; i++) await send(at);
    await updateTokenSettings(sys, at, { mode: "CYCLIC", min: 1, max: 50 });
    expect((await tokenOf((await send(at)).id)).tokenNo).toBe(4);
  });

  it("daily → cyclic holds today's live numbers in range; cyclic → daily never repeats a number issued today", async () => {
    const at = await outlet();
    await updateTokenSettings(sys, at, { mode: "DAILY" });
    const d1 = await send(at); // daily 1
    const d2 = await send(at); // daily 2
    await updateTokenSettings(sys, at, { mode: "CYCLIC", min: 1, max: 5 });
    expect(await held(at)).toEqual([1, 2]);
    const c = await send(at);
    expect((await tokenOf(c.id)).tokenNo).toBe(3);
    await cancelOrder(ctxAt(at), d1.id, "test");
    expect(await held(at)).toEqual([2, 3]);
    await updateTokenSettings(sys, at, { mode: "DAILY" });
    expect((await tokenOf((await send(at)).id)).tokenNo).toBe(4); // daily counter raised past the cyclic 3
    expect((await tokenOf(d2.id)).activeTokenId).not.toBeNull(); // held numbers stay held until released
  });
});
