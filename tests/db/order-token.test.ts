/**
 * Customer order tokens (V6 increment 2; docs/v6/ORDER_TOKEN_NUMBERING_SPECIFICATION.md), against the real services on
 * SQLite and PostgreSQL:
 *  - issue rule: confirmation only (kitchen send or settlement); a held bill has none; a failed confirmation (rollback)
 *    consumes no number;
 *  - one series per outlet and business day, consecutive from 1; outlets and restaurants are independent;
 *  - the token survives rounds, split (shared) and merge (follows the food); a cancelled order's token is never reused;
 *  - the prefix is stored as issued (a later prefix change affects new tokens only);
 *  - concurrency: 50 confirmations at one outlet, and two restaurants in parallel;
 *  - surfaces: bill, KOT print, guest tracking, sync wire, search (scoped to the caller's restaurant and outlets).
 * The business date itself is covered by tests/db/token-business-day.test.ts.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { systemContext } from "@/server/auth/context";
import type { AccessContext } from "@/server/db/scope";
import { runInTx } from "@/server/services/_workflow";
import { placeOrder, addOrderRound, cancelOrder } from "@/server/services/orders";
import { mergeOrders, splitOrder } from "@/server/services/orderOps";
import { createPayment, verifyPayment } from "@/server/services/payment";
import { assignOrderTokenTx } from "@/server/services/orderToken";
import { createOutlet, updateOutlet } from "@/server/services/masterData";
import { getOrderBill } from "@/server/services/bill";
import { listKOTs } from "@/server/services/kot";
import { createPrinter, printKot } from "@/server/services/printing";
import { getGuestOrder, guestOrderKey } from "@/server/services/guestOrdering";
import { getSyncOrder } from "@/server/sync/cloudFeed";
import { universalSearch } from "@/server/services/search";
import { outletBusinessDay } from "@/server/services/businessDay";
import { num } from "@/domain/money";
import { formatToken, parseTokenQuery, withToken } from "@/domain/token";
import { createKOTsForOrder } from "@/server/services/kot";

const onPostgres = /^postgres(ql)?:/.test(process.env.DATABASE_URL ?? "");
const RUN = Date.now().toString(36);
let orgA: string, orgB: string, dishA: string, barA: string, dishB: string;
let sysA: AccessContext, sysB: AccessContext;
let seq = 0;

type Placed = Awaited<ReturnType<typeof placeOrder>>;

async function outlet(org: string, extra: Record<string, unknown> = {}) {
  const o = await createOutlet(systemContext(org), { code: `K${RUN}${++seq}`, name: `Tok ${seq}`, timezone: "Asia/Kolkata", ...extra } as Parameters<typeof createOutlet>[1]);
  // These are the daily-series rules (§2); outlets default to the cyclic range (§8, tests/db/order-token-cyclic.test.ts).
  await prisma.outlet.update({ where: { id: o.id }, data: { tokenMode: "DAILY" } });
  return o.id;
}
const ctxFor = (org: string, outletId: string) => systemContext(org, [outletId]);
const send = (org: string, outletId: string, menuItemId: string, extra: Record<string, unknown> = {}) =>
  placeOrder(ctxFor(org, outletId), { outletId, channel: "TAKEAWAY", submit: true, items: [{ menuItemId, qty: 1 }], ...extra } as Parameters<typeof placeOrder>[1]);
const tokenOf = (id: string) => prisma.order.findUniqueOrThrow({ where: { id }, select: { token: true, tokenNo: true, tokenDate: true } });
const role = (org: string, outletId: string, r: string): AccessContext => ({ userId: `u-${r}-${RUN}`, organizationId: org, outletIds: [outletId], roles: [r], outletRoles: { [outletId]: [r] }, orgRoles: [], isOrgWide: false, isSuperAdmin: false });

async function payInFull(ctx: AccessContext, orderId: string) {
  const o = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
  const p = await createPayment(ctx, orderId, { method: "CASH", amount: num(o.total) } as Parameters<typeof createPayment>[2]);
  await verifyPayment(ctx, p.id);
}

beforeAll(async () => {
  orgA = (await prisma.organization.create({ data: { name: `Token A ${RUN}` } })).id;
  orgB = (await prisma.organization.create({ data: { name: `Token B ${RUN}` } })).id;
  dishA = (await prisma.menuItem.create({ data: { organizationId: orgA, name: `Idli ${RUN}`, price: 80, taxPct: 5, station: "KITCHEN" } })).id;
  barA = (await prisma.menuItem.create({ data: { organizationId: orgA, name: `Coffee ${RUN}`, price: 40, taxPct: 5, station: "BAR" } })).id;
  dishB = (await prisma.menuItem.create({ data: { organizationId: orgB, name: `Vada ${RUN}`, price: 60, taxPct: 5, station: "KITCHEN" } })).id;
  sysA = systemContext(orgA);
  sysB = systemContext(orgB);
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("domain", () => {
  it("formats, parses and labels tokens", () => {
    expect(formatToken(null, 7)).toBe("7");
    expect(formatToken("T", 17)).toBe("T17");
    expect(() => formatToken("T", 0)).toThrow(RangeError);
    expect(parseTokenQuery("17")).toEqual({ label: "17", number: 17 });
    expect(parseTokenQuery("token 17")).toEqual({ label: "17", number: 17 });
    expect(parseTokenQuery("t17")).toEqual({ label: "T17", number: 17 });
    expect(parseTokenQuery("paneer")).toBeNull();
    expect(withToken("#ABC123", "T5")).toBe("Token T5 · #ABC123");
    expect(withToken("#ABC123", null)).toBe("#ABC123");
  });
});

describe("issue rule", () => {
  it("a held bill has no token; the first kitchen send issues one with today's business date", async () => {
    const at = await outlet(orgA);
    const held = await placeOrder(ctxFor(orgA, at), { outletId: at, channel: "TAKEAWAY", hold: true, items: [{ menuItemId: dishA, qty: 1 }] } as Parameters<typeof placeOrder>[1]);
    expect((await tokenOf(held.id)).tokenNo).toBeNull();
    const o = await send(orgA, at, dishA);
    const t = await tokenOf(o.id);
    expect(t).toMatchObject({ token: "1", tokenNo: 1 });
    expect(t.tokenDate).toBe((await outletBusinessDay(prisma, ctxFor(orgA, at), at, new Date())).date);
  });

  it("an order settled without a kitchen send gets its token at settlement", async () => {
    const at = await outlet(orgA);
    const o = await placeOrder(ctxFor(orgA, at), { outletId: at, channel: "TAKEAWAY", items: [{ menuItemId: dishA, qty: 1 }] } as Parameters<typeof placeOrder>[1]);
    expect((await tokenOf(o.id)).tokenNo).toBeNull();
    await payInFull(ctxFor(orgA, at), o.id);
    expect((await tokenOf(o.id)).tokenNo).toBe(1);
  });

  it("a confirmation that rolls back consumes no number (gap-free), and issuing twice keeps the first token", async () => {
    const at = await outlet(orgA);
    const o = await prisma.order.create({ data: { organizationId: orgA, outletId: at, status: "OPEN" } });
    await expect(runInTx(prisma, async (tx) => { await assignOrderTokenTx(tx, o.id); throw new Error("printer exploded"); })).rejects.toThrow("printer exploded");
    expect((await tokenOf(o.id)).tokenNo).toBeNull();
    const first = await runInTx(prisma, (tx) => assignOrderTokenTx(tx, o.id));
    expect(first?.tokenNo).toBe(1);
    const again = await runInTx(prisma, (tx) => assignOrderTokenTx(tx, o.id));
    expect(again).toEqual(first);
    const next = await send(orgA, at, dishA);
    expect((await tokenOf(next.id)).tokenNo).toBe(2);
  });
});

describe("numbering (rewritten TOK-GAP criteria)", () => {
  it("consecutive per outlet; a second outlet and a second restaurant each start at 1", async () => {
    const a1 = await outlet(orgA), a2 = await outlet(orgA), b1 = await outlet(orgB);
    const nums: number[] = [];
    for (let i = 0; i < 3; i++) nums.push((await tokenOf((await send(orgA, a1, dishA)).id)).tokenNo!);
    expect(nums).toEqual([1, 2, 3]);
    expect((await tokenOf((await send(orgA, a2, dishA)).id)).tokenNo).toBe(1);
    expect((await tokenOf((await send(orgB, b1, dishB)).id)).tokenNo).toBe(1);
    expect((await tokenOf((await send(orgA, a1, dishA)).id)).tokenNo).toBe(4);
  });

  it("one token per order across stations and rounds, while each station and round still gets its own KOT", async () => {
    const at = await outlet(orgA);
    const o = await placeOrder(ctxFor(orgA, at), { outletId: at, channel: "TAKEAWAY", submit: true, items: [{ menuItemId: dishA, qty: 1 }, { menuItemId: barA, qty: 1 }] } as Parameters<typeof placeOrder>[1]);
    const t = await tokenOf(o.id);
    await addOrderRound(ctxFor(orgA, at), o.id, { items: [{ menuItemId: dishA, qty: 1 }] });
    expect(await prisma.kot.count({ where: { orderId: o.id } })).toBe(3);
    expect(await tokenOf(o.id)).toEqual(t);
    expect(t.tokenNo).toBe(1);
  });

  it("KOT numbers are per outlet on both databases (ACC-D3 fixed): a new outlet's first ticket is 1", async () => {
    const a = await outlet(orgA), b = await outlet(orgB);
    await send(orgA, a, dishA);
    const kb = await send(orgB, b, dishB);
    const ka = await send(orgA, a, dishA);
    expect((await prisma.kot.findFirstOrThrow({ where: { orderId: kb.id } })).number).toBe(1);
    expect((await prisma.kot.findFirstOrThrow({ where: { orderId: ka.id } })).number).toBe(2);
  });

  it("a new business day restarts at 1 while the KOT series continues", async () => {
    const at = await outlet(orgA);
    const today = await send(orgA, at, dishA);
    const tomorrow = new Date(Date.now() + 26 * 3600_000);
    const o = await prisma.order.create({ data: { organizationId: orgA, outletId: at, status: "OPEN" } });
    const t = await runInTx(prisma, (tx) => assignOrderTokenTx(tx, o.id, tomorrow));
    expect(t?.tokenNo).toBe(1);
    expect(t?.tokenDate).not.toBe((await tokenOf(today.id)).tokenDate);
    // Back on today's date, today's series continues where it was.
    expect((await tokenOf((await send(orgA, at, dishA)).id)).tokenNo).toBe(2);
  });

  it("a cancelled order's token is never reused", async () => {
    const at = await outlet(orgA);
    const c = await send(orgA, at, dishA);
    await cancelOrder(ctxFor(orgA, at), c.id, "Guest left");
    expect((await tokenOf(c.id)).tokenNo).toBe(1);
    expect((await tokenOf((await send(orgA, at, dishA)).id)).tokenNo).toBe(2);
  });

  it("a split-off bill shares the token; a held bill that absorbs a sent order takes that order's token", async () => {
    const at = await outlet(orgA);
    const ctx = ctxFor(orgA, at);
    const o = await placeOrder(ctx, { outletId: at, channel: "TAKEAWAY", submit: true, items: [{ menuItemId: dishA, qty: 1 }, { menuItemId: barA, qty: 1 }] } as Parameters<typeof placeOrder>[1]);
    const line = (await prisma.orderItem.findFirstOrThrow({ where: { orderId: o.id, menuItemId: barA } })).id;
    const split = await splitOrder(ctx, o.id, { lines: [{ orderItemId: line }] }, `split-${RUN}`);
    expect(await tokenOf(split.order.id)).toEqual(await tokenOf(o.id));

    const held = await placeOrder(ctx, { outletId: at, channel: "TAKEAWAY", items: [{ menuItemId: dishA, qty: 1 }] } as Parameters<typeof placeOrder>[1]);
    const sent = await send(orgA, at, dishA);
    const sentToken = await tokenOf(sent.id);
    await mergeOrders(ctx, held.id, { fromOrderId: sent.id });
    expect(await tokenOf(held.id)).toEqual(sentToken);
  });

  it("the prefix is printed as issued: changing it affects new tokens only; an invalid prefix is refused", async () => {
    const at = await outlet(orgA, { tokenPrefix: "t" });
    const first = await send(orgA, at, dishA);
    expect((await tokenOf(first.id)).token).toBe("T1");
    await updateOutlet(sysA, at, { tokenPrefix: "Q-" });
    expect((await tokenOf(first.id)).token).toBe("T1");
    expect((await tokenOf((await send(orgA, at, dishA)).id)).token).toBe("Q-2");
    await expect(updateOutlet(sysA, at, { tokenPrefix: "TOOLONG" })).rejects.toThrow();
    await updateOutlet(sysA, at, { tokenPrefix: "" });
    expect((await tokenOf((await send(orgA, at, dishA)).id)).token).toBe("3");
  });
});

describe("concurrency", () => {
  const settled = (res: PromiseSettledResult<Placed>[]) => {
    for (const r of res) if (r.status === "rejected") expect((r.reason as { code?: string })?.code).toBe("P2034"); // retryable 503 only
    return res.filter((r): r is PromiseFulfilledResult<Placed> => r.status === "fulfilled").map((r) => r.value);
  };

  it("50 concurrent confirmations at one outlet: distinct, consecutive tokens and distinct KOT numbers", async () => {
    const at = await outlet(orgA);
    const ok = settled(await Promise.allSettled(Array.from({ length: 50 }, () => send(orgA, at, dishA))));
    if (onPostgres) expect(ok).toHaveLength(50);
    expect(ok.length).toBeGreaterThan(0);
    const rows = await prisma.order.findMany({ where: { outletId: at }, select: { tokenNo: true, tokenDate: true, kots: { select: { number: true } } } });
    expect(rows).toHaveLength(ok.length); // failed confirmations left nothing
    const tokens = rows.map((r) => r.tokenNo!).sort((a, b) => a - b);
    expect(tokens).toEqual(Array.from({ length: ok.length }, (_, i) => i + 1));
    const kots = rows.flatMap((r) => r.kots.map((k) => k.number)).sort((a, b) => a - b);
    expect(kots).toEqual(Array.from({ length: ok.length }, (_, i) => i + 1));
  });

  it("20 concurrent later rounds (SERIALIZABLE path) at one outlet: all succeed on PostgreSQL, distinct KOT numbers, tokens unchanged", async () => {
    // Round sends run SERIALIZABLE. Increment 3: on PostgreSQL the KOT number is taken outside that transaction
    // (counters.ts), so concurrent round-sends no longer conflict on the outlet's counter row. Before it, 1 of 20 ran out
    // of retries (2026-11-13).
    const at = await outlet(orgA);
    const orders: Placed[] = [];
    for (let i = 0; i < 20; i++) orders.push(await send(orgA, at, dishA));
    const before = await Promise.all(orders.map((o) => tokenOf(o.id)));
    const res = await Promise.allSettled(orders.map((o) => addOrderRound(ctxFor(orgA, at), o.id, { items: [{ menuItemId: dishA, qty: 1 }] })));
    const failed = res.filter((r) => r.status === "rejected") as PromiseRejectedResult[];
    for (const f of failed) expect(["P2034", "P2010"]).toContain((f.reason as { code?: string })?.code); // retryable 503 only
    if (onPostgres) expect(failed).toHaveLength(0);
    const kots = (await prisma.kot.findMany({ where: { outletId: at }, select: { number: true } })).map((k) => k.number).sort((a, b) => a - b);
    expect(kots).toHaveLength(20 + 20 - failed.length);
    expect(new Set(kots).size).toBe(kots.length); // never handed out twice
    // SQLite: gap-free. PostgreSQL: a round retried for another reason (an SSI false positive) may leave a KOT gap by design.
    if (!onPostgres) expect(kots).toEqual(Array.from({ length: kots.length }, (_, i) => i + 1));
    expect(await Promise.all(orders.map((o) => tokenOf(o.id)))).toEqual(before);
  });

  it("a kitchen send that rolls back: the token is not consumed on either database; the KOT number is a gap on PostgreSQL only", async () => {
    const at = await outlet(orgA);
    await send(orgA, at, dishA); // token 1, KOT 1
    const o = await placeOrder(ctxFor(orgA, at), { outletId: at, channel: "TAKEAWAY", items: [{ menuItemId: dishA, qty: 1 }] } as Parameters<typeof placeOrder>[1]);
    await expect(runInTx(prisma, async (tx) => { await createKOTsForOrder(tx, ctxFor(orgA, at), o.id); throw new Error("printer exploded"); })).rejects.toThrow("printer exploded");
    expect((await tokenOf(o.id)).tokenNo).toBeNull();
    expect(await prisma.kot.count({ where: { orderId: o.id } })).toBe(0);
    const next = await send(orgA, at, dishA);
    expect((await tokenOf(next.id)).tokenNo).toBe(2); // tokens: gap-free
    expect((await prisma.kot.findFirstOrThrow({ where: { orderId: next.id } })).number).toBe(onPostgres ? 3 : 2);
  });

  it("two restaurants confirming in parallel keep independent series", async () => {
    const a = await outlet(orgA), b = await outlet(orgB);
    const res = await Promise.allSettled(Array.from({ length: 40 }, (_, i) => (i % 2 ? send(orgA, a, dishA) : send(orgB, b, dishB))));
    settled(res);
    for (const id of [a, b]) {
      const t = (await prisma.order.findMany({ where: { outletId: id }, select: { tokenNo: true } })).map((r) => r.tokenNo!).sort((x, y) => x - y);
      expect(t).toEqual(Array.from({ length: t.length }, (_, i) => i + 1));
    }
  });
});

describe("surfaces", () => {
  let at: string, order: Placed, token: string;
  beforeAll(async () => {
    at = await outlet(orgA, { tokenPrefix: "S" });
    order = await send(orgA, at, dishA);
    token = (await tokenOf(order.id)).token!;
  });

  it("KDS, bill and the printed KOT carry the token", async () => {
    const ctx = ctxFor(orgA, at);
    expect((await listKOTs(prisma, ctx, { outletId: at })).find((k) => k.orderId === order.id)?.order?.token).toBe(token);
    expect((await getOrderBill(prisma, ctx, order.id)).token).toBe(token);
    await createPrinter(ctx, { outletId: at, name: `Pass ${RUN}`, role: "BOTH", transport: "SIMULATED" });
    const kot = await prisma.kot.findFirstOrThrow({ where: { orderId: order.id } });
    const [job] = await printKot(ctx, kot.id);
    // The token in its box (Owner sample 2026-11-22): "TOKEN #12" for a number, "TOKEN S1" with a prefix.
    expect((await prisma.printJob.findUniqueOrThrow({ where: { id: job.id } })).content).toContain(/^\d+$/.test(token) ? `TOKEN #${token}` : `TOKEN ${token}`);
  });

  it("guest tracking and the sync wire show the token as issued; an order without one sends no token field", async () => {
    await prisma.order.update({ where: { id: order.id }, data: { source: "QR" } });
    expect((await getGuestOrder(order.id, guestOrderKey(order.id))).token).toBe(token);
    const wire = await getSyncOrder(prisma, ctxFor(orgA, at), order.id);
    expect(wire).toMatchObject({ token, tokenNo: 1 });
    const bare = await prisma.order.create({ data: { organizationId: orgA, outletId: at, status: "OPEN", source: "QR" } });
    expect("token" in (await getSyncOrder(prisma, ctxFor(orgA, at), bare.id))).toBe(false);
    await expect(getGuestOrder(order.id, "wrong-key")).rejects.toThrow();
  });

  it("search finds the order by token label and by number, only inside the caller's restaurant and outlets", async () => {
    const ids = async (ctx: AccessContext, q: string) => (await universalSearch(prisma, ctx, { q })).groups.find((g) => g.type === "order")?.items.map((i) => i.id) ?? [];
    expect(await ids(ctxFor(orgA, at), token.toLowerCase())).toContain(order.id);
    expect(await ids(ctxFor(orgA, at), `token ${token}`)).toContain(order.id);
    const byNumber = await universalSearch(prisma, ctxFor(orgA, at), { q: "token 1" });
    const hit = byNumber.groups.find((g) => g.type === "order")?.items.find((i) => i.id === order.id);
    expect(hit?.title).toContain(`Token ${token}`);
    expect(hit?.subtitle).toContain((await tokenOf(order.id)).tokenDate!);
    // Another restaurant (even a super admin there) and a manager at another outlet of the same restaurant see nothing.
    expect(await ids(sysB, token)).not.toContain(order.id);
    const other = await outlet(orgA);
    expect(await ids(role(orgA, other, "MANAGER"), token)).not.toContain(order.id);
    expect(await ids(role(orgA, at, "MANAGER"), token)).toContain(order.id);
  });
});
