/** Must-do (money): reconcile against the payments report downloaded from the gateway (CSV), no API keys needed. */
import { describe, it, expect, beforeAll } from "vitest";
import { prisma } from "@/server/db/client";
import { parseSettlementCsv } from "@/domain/settlementCsv";
import { CsvParseError } from "@/domain/csv";
import { createMenuItem } from "@/server/services/menu";
import { placeOrder } from "@/server/services/orders";
import { runPaymentReconciliationFromFile } from "@/server/services/reconciliation";
import { ForbiddenError } from "@/server/db/scope";
import { makeEnv, type Env } from "./growthSupport";
import { toBusinessDate } from "@/domain/time";

describe("reading a gateway report", () => {
  it("keeps payment rows, maps statuses and rupee amounts, finds columns by name", () => {
    const rows = parseSettlementCsv([
      "Entity ID,Type,Amount,Status,Created At",
      "pay_A,payment,\"1,250.50\",captured,2026-11-30 13:00:00",
      "rfnd_X,refund,100,processed,2026-11-30 14:00:00",
      "pay_B,payment,80,failed,2026-11-30 15:00:00",
      "pay_C,payment,90,authorized,2026-11-30 15:30:00",
    ].join("\n"));
    expect(rows.map((r) => [r.providerRef, r.amount, r.status])).toEqual([["pay_A", 1250.5, "CAPTURED"], ["pay_B", 80, "FAILED"]]);
  });
  it("refuses a file without a reference or amount column", () => {
    expect(() => parseSettlementCsv("name,total\nx,1")).toThrow(CsvParseError);
  });
});

describe("matching the report against the outlet's payments", () => {
  let env: Env, day: string;
  const RUN = Date.now().toString(36);
  beforeAll(async () => {
    env = await makeEnv("Gwr");
    const item = (await createMenuItem(env.owner, { name: `Tea ${RUN}`, price: 100 })).id;
    const order = await placeOrder(env.owner, { outletId: env.outletA, channel: "TAKEAWAY", submit: true, items: [{ menuItemId: item, qty: 1 }] });
    const pay = (ref: string, amount: number) => prisma.payment.create({ data: { organizationId: env.orgId, outletId: env.outletA, orderId: order.id, method: "UPI", amount, status: "SUCCESS", provider: "razorpay", providerRef: ref } });
    await pay(`pay_ok_${RUN}`, 100);
    await pay(`pay_diff_${RUN}`, 100);
    await pay(`pay_gone_${RUN}`, 50);
    day = toBusinessDate(new Date(), "Asia/Kolkata");
  });

  it("flags differences, payments the gateway does not know, and gateway payments we do not have", async () => {
    const csv = ["payment_id,amount,status", `pay_ok_${RUN},100,captured`, `pay_diff_${RUN},90,captured`, `pay_new_${RUN},40,captured`].join("\n");
    const recon = await runPaymentReconciliationFromFile(env.owner, { outletId: env.outletA, businessDate: day, providerName: "razorpay", csv });
    const byRef = Object.fromEntries(recon.lines.map((l) => [l.method, l.note?.split(":")[0]]));
    expect(byRef[`payment:pay_diff_${RUN}`]).toBe("MISMATCHED");
    expect(byRef[`payment:pay_new_${RUN}`]).toBe("MISSING_LOCAL");
    expect(byRef[`payment:pay_gone_${RUN}`]).toBe("MISSING_AT_PROVIDER");
    expect(byRef[`payment:pay_ok_${RUN}`]).toBeUndefined();
  });

  it("only people with reconciliation rights may run it", async () => {
    await expect(runPaymentReconciliationFromFile(env.cashier, { outletId: env.outletA, businessDate: day, providerName: "razorpay", csv: "payment_id,amount\np,1" })).rejects.toBeInstanceOf(ForbiddenError);
  });
});
