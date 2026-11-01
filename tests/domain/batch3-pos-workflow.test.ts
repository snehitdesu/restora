/**
 * MVP Batch 3 — Complete dine-in workflow test
 * Staff login → POS order → Kitchen ticket → Payment → Daily reconciliation
 *
 * This tests the full CodersCafe workflow with existing infrastructure.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { systemContext } from "@/server/auth/context";
import { type AccessContext, ValidationError } from "@/server/db/scope";

// Services
import { createOrder, placeOrder, submitOrder, cancelOrder, getOrder } from "@/server/services/orders";
import { createPayment, verifyPayment } from "@/server/services/payment";
import { listKOTs, updateKOTStatus } from "@/server/services/kot";
import { getOrderBill } from "@/server/services/bill";
import { createMenuItem } from "@/server/services/menu";

const RUN = Date.now().toString(36);
let orgId: string, outletId: string, tableId: string, dosaId: string;
let ownerCtx: AccessContext, cashierCtx: AccessContext, kitchenCtx: AccessContext;

beforeAll(async () => {
  // Setup organization and outlet
  orgId = (await prisma.organization.create({ data: { name: `Batch3-${RUN}` } })).id;
  outletId = (await prisma.outlet.create({ data: { organizationId: orgId, code: `B3${RUN}`, name: "Test Outlet" } })).id;

  // Create users
  const owner = await prisma.user.create({ data: { organizationId: orgId, email: `owner-${RUN}@test.local`, name: "Owner", passwordHash: "hash" } });
  const cashier = await prisma.user.create({ data: { organizationId: orgId, email: `cashier-${RUN}@test.local`, name: "Cashier", passwordHash: "hash" } });
  const kitchen = await prisma.user.create({ data: { organizationId: orgId, email: `kitchen-${RUN}@test.local`, name: "Kitchen", passwordHash: "hash" } });

  // Create memberships
  await prisma.membership.create({ data: { organizationId: orgId, userId: owner.id, role: "OWNER" } });
  await prisma.membership.create({ data: { organizationId: orgId, userId: cashier.id, outletId, role: "CASHIER" } });
  await prisma.membership.create({ data: { organizationId: orgId, userId: kitchen.id, outletId, role: "KITCHEN" } });

  // Create contexts
  ownerCtx = systemContext(orgId, [outletId]);
  cashierCtx = { userId: cashier.id, organizationId: orgId, outletIds: [outletId], roles: [], outletRoles: { [outletId]: ["CASHIER"] }, orgRoles: [], isOrgWide: false, isSuperAdmin: false };
  kitchenCtx = { userId: kitchen.id, organizationId: orgId, outletIds: [outletId], roles: [], outletRoles: { [outletId]: ["KITCHEN"] }, orgRoles: [], isOrgWide: false, isSuperAdmin: false };

  // Create table
  tableId = (await prisma.restaurantTable.create({ data: { organizationId: orgId, outletId, code: "T1", capacity: 4 } })).id;

  // Create kitchen station
  await prisma.kitchenStation.create({ data: { organizationId: orgId, outletId, name: "KITCHEN" } });

  // Create menu items
  dosaId = (await createMenuItem(ownerCtx, { name: `Dosa ${RUN}`, price: 120, taxPct: 5 })).id;
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("Batch 3 — Complete Dine-In Workflow", () => {
  it("should create a dine-in order", async () => {
    const order = await createOrder(ownerCtx, {
      outletId,
      channel: "DINE_IN",
      tableId,
      covers: 2,
    });

    expect(order).toMatchObject({
      status: "OPEN",
      channel: "DINE_IN",
      tableId,
      covers: 2,
      subtotal: expect.any(Object),
    });
    expect(order.id).toBeTruthy();
  });

  it("should add items to order and calculate totals", async () => {
    // Add item via placeOrder (atomic)
    const placed = await placeOrder(ownerCtx, {
      outletId,
      channel: "DINE_IN",
      tableId,
      covers: 1,
      items: [{ menuItemId: dosaId, qty: 1 }],
    });

    expect(placed).toMatchObject({
      status: "OPEN",
    });
    expect(placed.items).toHaveLength(1);
    expect(placed.items[0].menuItemId).toBe(dosaId);
    expect(Number(placed.items[0].qty)).toBe(1);

    // Verify pricing: 120 + 5% tax = 126
    expect(Number(placed.total)).toBe(126);
  });

  it("should submit order and create kitchen tickets", async () => {
    const order = await placeOrder(ownerCtx, {
      outletId,
      channel: "DINE_IN",
      tableId,
      items: [{ menuItemId: dosaId, qty: 2 }],
      submit: true, // Automatically sends to kitchen
    });

    expect(order).toMatchObject({
      status: "SENT",
    });
    expect(order.kots).toHaveLength(1);

    // Verify KOT in database
    const kots = await listKOTs(prisma, ownerCtx, { outletId, status: ["NEW"] });
    expect(kots).toHaveLength(1);
    expect(kots[0]).toMatchObject({
      orderId: order.id,
      status: "NEW",
    });
  });

  it("kitchen should accept and prepare ticket", async () => {
    const order = await placeOrder(ownerCtx, {
      outletId,
      channel: "DINE_IN",
      tableId,
      items: [{ menuItemId: dosaId, qty: 1 }],
      submit: true,
    });

    const kot = order.kots[0];

    // Kitchen accepts
    const accepted = await updateKOTStatus(kitchenCtx, kot.id, "ACCEPTED");
    expect(accepted).toMatchObject({ status: "ACCEPTED", acceptedAt: expect.any(Date) });

    // Kitchen starts preparing
    const preparing = await updateKOTStatus(kitchenCtx, kot.id, "PREPARING");
    expect(preparing).toMatchObject({ status: "PREPARING", startedAt: expect.any(Date) });

    // Kitchen marks ready
    const ready = await updateKOTStatus(kitchenCtx, kot.id, "READY");
    expect(ready).toMatchObject({ status: "READY", readyAt: expect.any(Date) });
  });

  it("should record cash payment and settle order", async () => {
    const order = await placeOrder(ownerCtx, {
      outletId,
      channel: "DINE_IN",
      tableId,
      items: [{ menuItemId: dosaId, qty: 1 }], // 126 with tax
      submit: true,
    });

    // Create cash payment
    const payment = await createPayment(ownerCtx, order.id, {
      method: "CASH",
      amount: 126,
      tendered: 200, // Guest hands 200, gets 74 change
    });

    expect(payment).toMatchObject({
      status: "PENDING",
      method: "CASH",
    });
    expect(Number(payment.amount)).toBe(126);
    expect(Number(payment.tendered)).toBe(200);

    // Verify payment (cashier confirms cash received)
    const verified = await verifyPayment(ownerCtx, payment.id);
    expect(verified).toMatchObject({
      payment: expect.objectContaining({
        status: "SUCCESS",
      }),
      orderSettled: true,
    });

    // Verify order is now PAID
    const settled = await getOrder(prisma, ownerCtx, order.id);
    expect(settled).toMatchObject({
      status: "PAID",
      paidAt: expect.any(Date),
    });
  });

  it("should prevent overpayment", async () => {
    const order = await placeOrder(ownerCtx, {
      outletId,
      channel: "DINE_IN",
      tableId,
      items: [{ menuItemId: dosaId, qty: 1 }], // 126
    });

    // Try to pay more than order total
    await expect(
      createPayment(ownerCtx, order.id, {
        method: "CASH",
        amount: 200, // More than 126
      })
    ).rejects.toThrow("exceeds outstanding");
  });

  it("should allow partial payments", async () => {
    const order = await placeOrder(ownerCtx, {
      outletId,
      channel: "DINE_IN",
      tableId,
      items: [{ menuItemId: dosaId, qty: 2 }], // 252
    });

    // First payment (partial): 120
    const p1 = await createPayment(ownerCtx, order.id, {
      method: "CASH",
      amount: 120,
    });
    const v1 = await verifyPayment(ownerCtx, p1.id);
    expect(v1.orderSettled).toBe(false); // Not fully settled yet

    // Second payment (remainder): 132 to complete 252
    const p2 = await createPayment(ownerCtx, order.id, {
      method: "CASH",
      amount: 132,
    });
    const verified = await verifyPayment(ownerCtx, p2.id);
    expect(verified.orderSettled).toBe(true);
  });

  it("should prevent duplicate successful payments", async () => {
    const order = await placeOrder(ownerCtx, {
      outletId,
      channel: "DINE_IN",
      tableId,
      items: [{ menuItemId: dosaId, qty: 1 }],
    });

    // Create and verify payment with idempotency key
    const key = `pay-${RUN}-1`;
    const p1 = await createPayment(ownerCtx, order.id, { method: "CASH", amount: 126, idempotencyKey: key });
    await verifyPayment(ownerCtx, p1.id);

    // Retry with same key should return same payment
    const p2 = await createPayment(ownerCtx, order.id, { method: "CASH", amount: 126, idempotencyKey: key });
    expect(p2.id).toBe(p1.id);

    // Verify order settled only once
    const payments = await prisma.payment.findMany({ where: { orderId: order.id, status: "SUCCESS" } });
    expect(payments).toHaveLength(1);
  });

  it("should cancel order with audit trail", async () => {
    const order = await placeOrder(ownerCtx, {
      outletId,
      channel: "DINE_IN",
      tableId,
      items: [{ menuItemId: dosaId, qty: 1 }],
      submit: true,
    });

    const cancelled = await cancelOrder(ownerCtx, order.id, "Customer changed mind");
    expect(cancelled).toMatchObject({
      status: "CANCELLED",
    });

    // Verify audit log exists with cancellation details
    const audit = await prisma.auditLog.findFirst({
      where: {
        entityType: "Order",
        entityId: order.id,
      },
      orderBy: { createdAt: "desc" },
    });
    expect(audit).toBeTruthy();
    // Audit after field contains JSON with reason
    expect(audit?.after).toContain("reason");
  });

  it("should generate bill for order", async () => {
    const order = await placeOrder(ownerCtx, {
      outletId,
      channel: "DINE_IN",
      tableId,
      items: [{ menuItemId: dosaId, qty: 1 }],
    });

    const bill = await getOrderBill(prisma, ownerCtx, order.id);
    expect(bill).toMatchObject({
      orderId: order.id,
      subtotal: expect.any(String), // Decimal returns as string
      tax: expect.any(String),
      total: expect.any(String),
    });
    expect(bill.subtotal).toBe("120.00");
    expect(bill.tax).toBe("6.00");
    expect(bill.total).toBe("126.00");
  });

  it("should maintain consistency across order/payment/bill", async () => {
    const order = await placeOrder(ownerCtx, {
      outletId,
      channel: "DINE_IN",
      tableId,
      items: [{ menuItemId: dosaId, qty: 1 }], // 126 with tax
      submit: true,
    });

    // Record payment
    const payment = await createPayment(ownerCtx, order.id, {
      method: "CASH",
      amount: 126,
    });
    await verifyPayment(ownerCtx, payment.id);

    // Get bill
    const bill = await getOrderBill(prisma, ownerCtx, order.id);

    // Verify totals match
    expect(Number(order.total)).toBe(Number(bill.total));
    expect(Number(order.subtotal)).toBe(Number(bill.subtotal));
    expect(Number(order.tax)).toBe(Number(bill.tax));
  });

  it("should list paid orders for daily reconciliation", async () => {
    // Create and pay 3 orders
    for (let i = 0; i < 3; i++) {
      const order = await placeOrder(ownerCtx, {
        outletId,
        channel: "DINE_IN",
        tableId,
        items: [{ menuItemId: dosaId, qty: 1 }],
        submit: true,
      });

      const payment = await createPayment(ownerCtx, order.id, { method: "CASH", amount: 126 });
      await verifyPayment(ownerCtx, payment.id);
    }

    // Query paid orders
    const orders = await prisma.order.findMany({
      where: {
        organizationId: orgId,
        outletId,
        status: "PAID",
      },
    });

    expect(orders.length).toBeGreaterThanOrEqual(3);
  });
});
