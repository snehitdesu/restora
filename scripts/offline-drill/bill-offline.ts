/**
 * Offline-billing drill: takes bills on the COUNTER's engine database (DATABASE_URL = the engine's scratch file,
 * AHAROS_OFFLINE_COUNTER=1) as the person who was signed in: paid UPI bills, then one cancelled order, using the same
 * services the POS screen uses. argv: <userId> <paidCount> <cancelledCount>. Prints one JSON line.
 */
import { prisma } from "@/server/db/client";
import { buildAccessContext } from "@/server/auth/context";
import { cancelOrder, placeOrder } from "@/server/services/orders";
import { createPayment, verifyPayment } from "@/server/services/payment";
import { settleAfterCommit } from "@/server/services/afterCommit";

async function main() {
  const [userId, paid, cancelled] = [process.argv[2], Number(process.argv[3]), Number(process.argv[4])];
  const ctx = await buildAccessContext(prisma, userId);
  const outletId = ctx.outletIds[0];
  const tea = await prisma.menuItem.findFirstOrThrow({ where: { name: "Tea", active: true } });
  const out: Array<{ id: string; invoiceNo: string | null; status: string }> = [];
  for (let i = 0; i < paid; i++) {
    const o = await placeOrder(ctx, { outletId, channel: "TAKEAWAY", submit: false, items: [{ menuItemId: tea.id, qty: i + 1 }] } as never);
    const total = Number((await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).total);
    const p = await createPayment(ctx, o.id, { method: "UPI", amount: total });
    await verifyPayment(ctx, p.id);
    await settleAfterCommit();
    const done = await prisma.order.findUniqueOrThrow({ where: { id: o.id } });
    out.push({ id: o.id, invoiceNo: done.invoiceNo, status: done.status });
  }
  for (let i = 0; i < cancelled; i++) {
    const o = await placeOrder(ctx, { outletId, channel: "TAKEAWAY", submit: false, items: [{ menuItemId: tea.id, qty: 1 }] } as never);
    await cancelOrder(ctx, o.id, "guest changed their mind");
    out.push({ id: o.id, invoiceNo: null, status: "CANCELLED" });
  }
  console.log("BILLS " + JSON.stringify(out));
  await prisma.$disconnect();
  process.exit(0); // a service timer must not keep this helper alive
}
main().catch((e) => { console.error(e); process.exit(1); });
