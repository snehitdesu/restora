/**
 * Final acceptance (2026-11-13): token-number and bill acceptance, against the real services.
 *
 * RESTORA has no customer token. The number the kitchen and the counter call out is the KOT number ("KOT 12"); the
 * order itself is identified by the last six characters of its id ("#K3F9QZ") and, once paid, by its invoice number.
 * These tests prove what the KOT number does and record, as GAP tests, the acceptance criteria it does not meet (daily
 * reset, business-day boundary, one number per order, per-restaurant numbering on PostgreSQL). A GAP test asserts the
 * current behaviour so the suite stays green; it must be rewritten when the feature is built.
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

const onPostgres = /^postgres(ql)?:/.test(process.env.DATABASE_URL ?? "");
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
  A = (await prisma.outlet.create({ data: { organizationId: orgId, code: `TA${RUN}`, name: "Token A", address: "1 First Road, Hyderabad", gstin: GSTIN_TS, invoiceSeries: "TOKA" } })).id;
  B = (await prisma.outlet.create({ data: { organizationId: orgId, code: `TB${RUN}`, name: "Token B", invoiceSeries: "TOKB" } })).id;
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
  it("TOK-01 sequential: each confirmed order's ticket number is above the previous one (gap-free on SQLite)", async () => {
    const got: number[] = [];
    for (let i = 0; i < 4; i++) got.push(...(await kotNumbers((await takeaway(A, [{ menuItemId: dosa, qty: 1 }])).id)));
    expect(got).toHaveLength(4);
    for (let i = 1; i < got.length; i++) expect(got[i]).toBeGreaterThan(got[i - 1]);
    if (!onPostgres) expect(got[3] - got[0]).toBe(3);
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
    expect(content).toContain(`KOT ${kot.number}`);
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
    // GAP: the KOT number itself is not searchable (a guest saying "token 12" cannot be looked up by that number).
    const byNumber = await universalSearch(prisma, sys, { q: String(n).padStart(2, "0") });
    expect(byNumber.groups.find((g) => g.type === "order")?.items.map((i) => i.id) ?? []).not.toContain(o.id);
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

  it("TOK-GAP-1 one order can carry several numbers: one per kitchen station and one per round", async () => {
    const o = await takeaway(A, [{ menuItemId: dosa, qty: 1 }, { menuItemId: lassi, qty: 1 }]);
    expect((await kotNumbers(o.id)).length).toBe(2); // KITCHEN + BAR
    await addOrderRound(sys, o.id, { items: [{ menuItemId: dosa, qty: 1 }] });
    expect((await kotNumbers(o.id)).length).toBe(3);
  });

  it("TOK-GAP-2 no daily reset and no business-day boundary: numbering continues from yesterday's tickets", async () => {
    const y = await takeaway(A, [{ menuItemId: dosa, qty: 1 }]);
    const yesterday = new Date(Date.now() - 26 * 3600_000);
    await prisma.kot.updateMany({ where: { orderId: y.id }, data: { createdAt: yesterday } });
    await prisma.order.update({ where: { id: y.id }, data: { createdAt: yesterday } });
    const [last] = await kotNumbers(y.id);
    const [today] = await kotNumbers((await takeaway(A, [{ menuItemId: dosa, qty: 1 }])).id);
    expect(today).toBeGreaterThan(last); // a daily-reset token would start again at 1
    expect(today).not.toBe(1);
  });

  it("TOK-GAP-3 numbering per outlet: SQLite (desktop) starts each outlet at 1; PostgreSQL (hosted) shares one server-wide sequence", async () => {
    const [b1] = await kotNumbers((await takeaway(B, [{ menuItemId: dosa, qty: 1 }])).id);
    const [a] = await kotNumbers((await takeaway(A, [{ menuItemId: dosa, qty: 1 }])).id);
    if (onPostgres) {
      // One sequence for every outlet of every restaurant on the server: B's first ticket is not 1, and A's next
      // number has moved past it. A restaurant's numbers jump with other tenants' kitchen volume.
      expect(b1).toBeGreaterThan(1);
      expect(a).toBeGreaterThan(b1);
    } else {
      expect(b1).toBe(1);
      expect(a).toBeGreaterThan(1);
    }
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
        const text = plain(receiptDoc(bill, width, { timeLabel: "13 Nov 2026, 10:00" }));
        for (const line of text.split("\n")) expect(line.length, `"${line}" on ${width}`).toBeLessThanOrEqual(width);
        expect(text).toContain(`Paid ${method}`);
        expect(text).toContain(`-Rs.${bill.discount}`);
        expect(text).toMatch(/CGST 2\.5%/);
        expect(text).toMatch(/SGST 9%/);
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
      const doc = receiptDoc(long, width, { timeLabel: "13 Nov 2026, 10:00" });
      // Double-size lines take two columns per character.
      for (const l of doc) expect((l.text ?? "").length * (l.big ? 2 : 1), `"${l.text}" on ${width}`).toBeLessThanOrEqual(width);
      const text = plain(doc).replace(/\s+/g, " ");
      for (const words of ["Extraordinarily Long Restaurant Name Private Limited", "Banjara Hills Road Number Twelve Outlet", "Jeera Rice Combo", "no onion please", "the rice"]) expect(text).toContain(words);
      expect(text).toContain(`Rs.${long.lines[0].lineTotal}`);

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
