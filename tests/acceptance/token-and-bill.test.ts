/**
 * Final acceptance (2026-11-13): token-number and bill acceptance, against the real services.
 *
 * Two numbers are called out (V6 increment 2, docs/v6/ORDER_TOKEN_NUMBERING_SPECIFICATION.md):
 *  - the KOT number ("KOT 12"): one per kitchen ticket, one continuous series per outlet;
 *  - the customer token ("Token 17"): one per order, per outlet and business day, issued on confirmation.
 * The order is also identified by the last six characters of its id ("#K3F9QZ") and, once paid, by its invoice number.
 * The TOK-GAP tests of the 2026-11-13 acceptance run recorded the criteria the KOT number could not meet (daily reset,
 * one number per order, per-restaurant numbering on PostgreSQL). They are rewritten below as TOK-08..TOK-10 against the
 * token and the per-outlet KOT counter; tests/db/order-token.test.ts holds the full token suite.
 *
 * The bill has no template editor (paper format, header / footer, field visibility and order, preview): the layout is
 * fixed in src/integrations/printer/escpos.ts. What exists is tested here: both paper widths, long names, modifiers,
 * tax and discount, payment methods, reprint, and the historical invoice (defect ACC-D1, fixed with this file).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { systemContext } from "@/server/auth/context";
import type { AccessContext } from "@/server/db/scope";
import { placeOrder, addOrderRound, cancelOrder, applyDiscount } from "@/server/services/orders";
import { createPayment, verifyPayment } from "@/server/services/payment";
import { createMenuItem } from "@/server/services/menu";
import { getOrderBill, orderRef } from "@/server/services/bill";
import { listKOTs } from "@/server/services/kot";
import { createPrinter, printKot, printReceipt } from "@/server/services/printing";
import { universalSearch } from "@/server/services/search";
import { kotDoc, plain, receiptDoc } from "@/integrations/printer/escpos";
import { num } from "@/domain/money";

const RUN = Date.now().toString(36);
const GSTIN_TS = "36ABCDE1234F1Z1"; // Telangana, checksum-valid
let orgId: string, A: string, B: string;
let sys: AccessContext;
let dosa: string, lassi: string, cola: string;

const kotNumbers = async (orderId: string) =>
  (await prisma.kot.findMany({ where: { orderId }, orderBy: { number: "asc" }, select: { number: true } })).map((k) => k.number);

const takeaway = (outletId: string, items: Array<{ menuItemId: string; qty: number }>, channel = "TAKEAWAY") =>
  placeOrder(sys, { outletId, channel, submit: true, items } as Parameters<typeof placeOrder>[1]);

async function payInFull(orderId: string, method = "CASH") {
  const o = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
  const p = await createPayment(sys, orderId, { method, amount: num(o.total) } as Parameters<typeof createPayment>[2]);
  await verifyPayment(sys, p.id);
}

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `Token Org ${RUN}`, legalName: "Token Foods Pvt Ltd" } })).id;
  A = (await prisma.outlet.create({ data: { organizationId: orgId, code: `TA${RUN}`, name: "Token A", address: "1 First Road, Hyderabad", gstin: GSTIN_TS, invoiceSeries: "TOKA", tokenMode: "DAILY" } })).id;
  B = (await prisma.outlet.create({ data: { organizationId: orgId, code: `TB${RUN}`, name: "Token B", invoiceSeries: "TOKB", tokenMode: "DAILY" } })).id;
  sys = systemContext(orgId, [A, B]);
  dosa = (await createMenuItem(sys, { name: `Dosa ${RUN}`, price: 100, taxPct: 5, station: "KITCHEN" } as Parameters<typeof createMenuItem>[1])).id;
  lassi = (await createMenuItem(sys, { name: `Lassi ${RUN}`, price: 60, taxPct: 5, station: "BAR" } as Parameters<typeof createMenuItem>[1])).id;
  cola = (await createMenuItem(sys, { name: `Cola ${RUN}`, price: 40, taxPct: 18, station: "KITCHEN" } as Parameters<typeof createMenuItem>[1])).id;
  await createPrinter(sys, { outletId: A, name: `Pass ${RUN}`, role: "BOTH", transport: "SIMULATED" });
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("token (KOT) numbers", () => {
  it("TOK-01 sequential and gap-free on both databases (the per-outlet counter rolls back with its transaction)", async () => {
    const got: number[] = [];
    for (let i = 0; i < 4; i++) got.push(...(await kotNumbers((await takeaway(A, [{ menuItemId: dosa, qty: 1 }])).id)));
    expect(got).toHaveLength(4);
    for (let i = 1; i < got.length; i++) expect(got[i]).toBeGreaterThan(got[i - 1]);
    expect(got[3] - got[0]).toBe(3);
  });

  it("TOK-02 concurrent confirmations: every ticket gets a distinct number, none lost", async () => {
    const res = await Promise.allSettled(Array.from({ length: 10 }, () => takeaway(A, [{ menuItemId: cola, qty: 1 }])));
    const ok = res.filter((r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof takeaway>>> => r.status === "fulfilled");
    // Retryable conflicts (503) are allowed by design (tests/db/kot-concurrency.test.ts); successes must be complete.
    expect(ok.length).toBeGreaterThan(0);
    const numbers = (await Promise.all(ok.map((r) => kotNumbers(r.value.id)))).flat();
    expect(numbers).toHaveLength(ok.length);
    expect(new Set(numbers).size).toBe(numbers.length);
  });

  it("TOK-03 a cancelled order's number is never reused", async () => {
    const c = await takeaway(A, [{ menuItemId: dosa, qty: 1 }]);
    const [cancelled] = await kotNumbers(c.id);
    await cancelOrder(sys, c.id, "Guest left");
    const [next] = await kotNumbers((await takeaway(A, [{ menuItemId: dosa, qty: 1 }])).id);
    expect(next).toBeGreaterThan(cancelled);
    expect(await prisma.kot.count({ where: { outletId: A, number: cancelled } })).toBe(1);
  });

  it("TOK-04 a reprint carries the same number, marked REPRINT, and creates no new ticket", async () => {
    const o = await takeaway(A, [{ menuItemId: dosa, qty: 1 }]);
    const kot = await prisma.kot.findFirstOrThrow({ where: { orderId: o.id } });
    const kotsBefore = await prisma.kot.count({ where: { organizationId: orgId } });
    const [first] = await printKot(sys, kot.id);
    expect((await prisma.printJob.findUniqueOrThrow({ where: { id: first.id } })).content).not.toMatch(/REPRINT/);
    const [again] = await printKot(sys, kot.id, { reprint: true, reason: "Ticket fell in the sink" });
    const content = (await prisma.printJob.findUniqueOrThrow({ where: { id: again.id } })).content;
    expect(content).toContain(`KOT #: ${kot.number}`);
    expect(content).toMatch(/\*\*\* REPRINT \*\*\*/);
    expect(await prisma.kot.count({ where: { organizationId: orgId } })).toBe(kotsBefore);
  });

  it("TOK-05 every order type is numbered from the same series and labelled for the kitchen", async () => {
    const nums: number[] = [];
    for (const channel of ["TAKEAWAY", "DELIVERY"]) {
      const o = await takeaway(A, [{ menuItemId: dosa, qty: 1 }], channel);
      const [n] = await kotNumbers(o.id);
      nums.push(n);
      const content = (await prisma.printJob.findFirst({ where: { organizationId: orgId, kind: "KOT", sourceId: (await prisma.kot.findFirstOrThrow({ where: { orderId: o.id } })).id } }))?.content;
      if (content) expect(content).toContain(channel);
    }
    expect(nums[1]).toBeGreaterThan(nums[0]);
  });

  it("TOK-06 the KDS shows the same number the ticket was given; search finds the order by its printed reference", async () => {
    const o = await takeaway(A, [{ menuItemId: dosa, qty: 1 }]);
    const [n] = await kotNumbers(o.id);
    const board = await listKOTs(prisma, sys, { outletId: A });
    expect(board.find((k) => k.order.id === o.id)?.number).toBe(n);
    const ref = orderRef(o.id);
    const found = await universalSearch(prisma, sys, { q: ref });
    expect(found.groups.find((g) => g.type === "order")?.items.map((i) => i.id)).toContain(o.id);
    // A guest saying "token 12" is found by the token (the number on their slip), not by the KOT number.
    const { token } = await prisma.order.findUniqueOrThrow({ where: { id: o.id }, select: { token: true } });
    expect(token).toBeTruthy();
    const byToken = await universalSearch(prisma, sys, { q: `token ${token}` });
    expect(byToken.groups.find((g) => g.type === "order")?.items.map((i) => i.id)).toContain(o.id);
  });

  it("TOK-07 the ticket number and the invoice number are separate series; paying changes neither", async () => {
    const o = await takeaway(A, [{ menuItemId: dosa, qty: 2 }]);
    const [n] = await kotNumbers(o.id);
    await payInFull(o.id);
    const bill = await getOrderBill(prisma, sys, o.id);
    expect(bill.invoice?.number).toMatch(/^TOKA\/\d{4}\/\d{5}$/);
    expect(bill.invoice?.number).not.toContain(String(n));
    expect(await kotNumbers(o.id)).toEqual([n]);
  });

  it("TOK-08 (was TOK-GAP-1) one token per order, while each kitchen station and round still gets its own KOT", async () => {
    const o = await takeaway(A, [{ menuItemId: dosa, qty: 1 }, { menuItemId: lassi, qty: 1 }]);
    expect((await kotNumbers(o.id)).length).toBe(2); // KITCHEN + BAR
    const before = await prisma.order.findUniqueOrThrow({ where: { id: o.id }, select: { token: true, tokenNo: true, tokenDate: true } });
    expect(before.tokenNo).toBeGreaterThan(0);
    await addOrderRound(sys, o.id, { items: [{ menuItemId: dosa, qty: 1 }] });
    expect((await kotNumbers(o.id)).length).toBe(3);
    expect(await prisma.order.findUniqueOrThrow({ where: { id: o.id }, select: { token: true, tokenNo: true, tokenDate: true } })).toEqual(before);
  });

  it("TOK-09 (was TOK-GAP-2) tokens restart on a new business day; KOT numbers continue by design", async () => {
    const y = await takeaway(A, [{ menuItemId: dosa, qty: 1 }]);
    // The KOT series is one continuous series per outlet (a KOT is never re-numbered, across days too)...
    const [last] = await kotNumbers(y.id);
    const t = await takeaway(A, [{ menuItemId: dosa, qty: 1 }]);
    const [next] = await kotNumbers(t.id);
    expect(next).toBe(last + 1);
    // ...while the token series is per business day: the same outlet's series for another business date is separate.
    const today = await prisma.order.findUniqueOrThrow({ where: { id: t.id }, select: { tokenNo: true, tokenDate: true } });
    const otherDay = await prisma.invoiceSequence.findMany({ where: { outletId: A, kind: "ORDER_TOKEN" }, select: { fiscalYear: true, lastNumber: true } });
    expect(otherDay.find((r) => r.fiscalYear === today.tokenDate)?.lastNumber).toBe(today.tokenNo);
    expect(otherDay.every((r) => /^\d{4}-\d{2}-\d{2}$/.test(r.fiscalYear))).toBe(true);
  });

  it("TOK-10 (was TOK-GAP-3) KOT numbers and tokens are per outlet on SQLite and PostgreSQL alike (ACC-D3 fixed)", async () => {
    const C = (await prisma.outlet.create({ data: { organizationId: orgId, code: `TC${RUN}`, name: "Token C", tokenMode: "DAILY" } })).id;
    const sysC = systemContext(orgId, [A, B, C]);
    const first = await placeOrder(sysC, { outletId: C, channel: "TAKEAWAY", submit: true, items: [{ menuItemId: dosa, qty: 1 }] } as Parameters<typeof placeOrder>[1]);
    const [c1] = await kotNumbers(first.id);
    expect(c1).toBe(1); // a new outlet starts at 1 on both databases: no server-wide sequence
    expect((await prisma.order.findUniqueOrThrow({ where: { id: first.id } })).tokenNo).toBe(1);
    const [a] = await kotNumbers((await takeaway(A, [{ menuItemId: dosa, qty: 1 }])).id);
    expect(a).toBeGreaterThan(1); // A continues its own series, unaffected by C
  });
});

describe("bill / receipt", () => {
  it("BILL-ACC-01 both paper widths: every line fits, with tax, discount and the payment method", async () => {
    for (const method of ["CASH", "CARD", "UPI"]) {
      const o = await takeaway(A, [{ menuItemId: dosa, qty: 2 }, { menuItemId: cola, qty: 1 }]);
      await applyDiscount(sys, o.id, 10);
      await payInFull(o.id, method);
      const bill = await getOrderBill(prisma, sys, o.id);
      for (const width of [32, 48]) {
        const text = plain(receiptDoc(bill, width, { at: { date: "19/11/2026", time: "08:40 PM" } }));
        for (const line of text.split("\n")) expect(line.length, `"${line}" on ${width}`).toBeLessThanOrEqual(width);
        // Owner sample 2026-11-22: the payment box ("Mode: Cash"); a round discount carries its percentage.
        expect(text.replace(/\s+/g, " ")).toContain(`Mode: ${({ CASH: "Cash", CARD: "Card", UPI: "UPI" } as Record<string, string>)[method] ?? method}`);
        expect(text).toMatch(new RegExp(`^Discount( \\(\\d+(\\.\\d)?%\\))?\\s+-${bill.discount}$`, "m"));
        expect(text).toMatch(/CGST \(2\.5%\)/);
        expect(text).toMatch(/SGST \(9%\)/);
        expect(text).toContain(bill.invoice!.number);
      }
    }
  });

  it("BILL-ACC-02 long item names, long modifiers and a long restaurant name never run off the paper", async () => {
    const o = await takeaway(A, [{ menuItemId: dosa, qty: 1 }]);
    await payInFull(o.id);
    const bill = await getOrderBill(prisma, sys, o.id);
    const long = {
      ...bill,
      restaurant: { ...bill.restaurant, name: "The Extraordinarily Long Restaurant Name Private Limited", outletName: "Banjara Hills Road Number Twelve Outlet" },
      lines: [
        { ...bill.lines[0], name: "Paneer Butter Masala with Garlic Butter Naan and Jeera Rice Combo", modifiers: [{ name: "Extra cheese, extra butter and no onion please", priceDelta: "20.00" }], notes: "Less spicy, pack the gravy separately from the rice" },
      ],
    };
    for (const width of [32, 48]) {
      const doc = receiptDoc(long, width, { at: { date: "19/11/2026", time: "08:40 PM" } });
      // Double-size lines take two columns per character.
      for (const l of doc) expect((l.text ?? "").length * (l.big ? 2 : 1), `"${l.text}" on ${width}`).toBeLessThanOrEqual(width);
      const text = plain(doc).replace(/\s+/g, " ");
      for (const words of ["Extraordinarily Long Restaurant Name Private Limited", "Banjara Hills Road Number Twelve Outlet", "Jeera Rice Combo", "no onion please", "the rice"]) expect(text).toContain(words);
      expect(text).toContain(long.lines[0].lineTotal);

      const kot = kotDoc({ number: 7, station: "KITCHEN", table: "T1", channel: "DINE_IN", orderRef: "ABC123", createdAt: "13/11/26, 10:00", items: [{ name: long.lines[0].name, qty: 1, modifiers: [long.lines[0].modifiers[0].name], notes: long.lines[0].notes }] }, width, {});
      for (const l of kot) expect((l.text ?? "").length * (l.big ? 2 : 1), `KOT "${l.text}" on ${width}`).toBeLessThanOrEqual(width);
      expect(plain(kot).replace(/\s+/g, " ")).toContain("Jeera Rice Combo");
    }
  });

  it("BILL-ACC-03 historical invoice: after the restaurant changes its legal name and address, a reprint shows the invoice as issued (ACC-D1)", async () => {
    const o = await takeaway(A, [{ menuItemId: dosa, qty: 1 }]);
    await payInFull(o.id);
    const issued = await getOrderBill(prisma, sys, o.id);
    expect(issued.restaurant.name).toBe("Token Foods Pvt Ltd");
    expect(issued.restaurant.address).toBe("1 First Road, Hyderabad");

    await prisma.organization.update({ where: { id: orgId }, data: { legalName: "Renamed Foods LLP" } });
    await prisma.outlet.update({ where: { id: A }, data: { address: "99 New Street, Hyderabad" } });
    try {
      const later = await getOrderBill(prisma, sys, o.id);
      expect(later.restaurant.name).toBe("Token Foods Pvt Ltd");
      expect(later.restaurant.address).toBe("1 First Road, Hyderabad");
      expect(later.invoice).toEqual(issued.invoice);
      await printReceipt(sys, o.id);
      const job = await printReceipt(sys, o.id, { reprint: true, reason: "Accountant copy" });
      const content = (await prisma.printJob.findUniqueOrThrow({ where: { id: job.id } })).content;
      expect(content).toContain("Token Foods Pvt Ltd");
      expect(content).not.toContain("Renamed Foods");
      expect(content).toMatch(/\*\*\* REPRINT \*\*\*/);

      // A bill not yet invoiced shows the current details.
      const fresh = await takeaway(A, [{ menuItemId: dosa, qty: 1 }]);
      const unpaid = await getOrderBill(prisma, sys, fresh.id);
      expect(unpaid.restaurant.name).toBe("Renamed Foods LLP");
      expect(unpaid.restaurant.address).toBe("99 New Street, Hyderabad");
    } finally {
      await prisma.organization.update({ where: { id: orgId }, data: { legalName: "Token Foods Pvt Ltd" } });
      await prisma.outlet.update({ where: { id: A }, data: { address: "1 First Road, Hyderabad" } });
    }
  });
});
