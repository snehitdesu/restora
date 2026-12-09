/** Offline-billing drill: reads back what the stand-in cloud holds (DATABASE_URL = its scratch file). */
import { prisma } from "@/server/db/client";

async function main() {
  const orders = await prisma.order.findMany({ where: { externalRef: { startsWith: "offline:" } }, include: { payments: true }, orderBy: { createdAt: "asc" } });
  const invoices = await prisma.taxInvoice.findMany({ select: { number: true, orderId: true }, orderBy: { seq: "asc" } });
  const station = await prisma.printStation.findFirstOrThrow({ select: { offlinePending: true, offlineSince: true, offlineLastSyncAt: true } });
  const receipts = await prisma.syncOpReceipt.count();
  console.log("CLOUD " + JSON.stringify({
    orders: orders.map((o) => ({ ref: o.externalRef, status: o.status, invoiceNo: o.invoiceNo, total: Number(o.total), payments: o.payments.length })),
    invoices, receipts, station,
  }));
  await prisma.$disconnect();
  process.exit(0); // a service timer must not keep this helper alive
}
main().catch((e) => { console.error(e); process.exit(1); });
