import { prisma } from "@/server/db/client";
import { requireShell } from "@/lib/auth/shell";
import { getOrderBill } from "@/server/services/bill";
import { ForbiddenError, NotFoundError } from "@/server/db/scope";
import { ForbiddenPage } from "@/components/ui/States";
import { BillView } from "@/features/billing/BillView";
import { PrintButton } from "@/features/billing/PrintButton";
import { PrinterActions } from "@/features/billing/PrinterActions";
import { ThermalBill } from "@/features/billing/ThermalBill";
import { AutoPrint } from "@/features/billing/AutoPrint";
import { thermalBillDoc } from "@/server/services/printing";
import { EmailBillButton } from "@/features/billing/EmailBillButton";
import { messagingFor } from "@/server/services/integrations";
import { maskEmail, normalizeEmail } from "@/integrations/messaging";

export const dynamic = "force-dynamic";
export const metadata = { title: "Bill — RESTORA" };

/**
 * Printable bill / receipt for one order (view, print, reprint). Same authorization as GET /api/orders/:id/bill.
 *
 * What prints is the bill in the bill printer's own format (ThermalBill: the same lines, columns and placement as the
 * automatic print); the detailed bill below it is for the screen only. `?print=1` opens the print dialog at once
 * (the POS payment dialog's one-click "Print bill"); `&back=pos` returns to the POS when the dialog closes.
 */
export default async function PosBillPage({ params, searchParams }: { params: Promise<{ orderId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { orderId } = await params;
  const sp = await searchParams;
  const autoPrint = sp.print === "1";
  const back = typeof sp.back === "string" ? sp.back : null;
  const { ctx } = await requireShell(`/pos/bill/${orderId}`);
  let bill;
  try {
    bill = await getOrderBill(prisma, ctx, orderId);
  } catch (e) {
    if (e instanceof NotFoundError || e instanceof ForbiddenError) return <ForbiddenPage title="Bill not available" reason="This order doesn't exist or isn't at an outlet you can access." />;
    throw e;
  }
  const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId }, select: { outletId: true, customer: { select: { email: true } } } });
  // E-mail the bill (Owner, 2026-11-19): offered only when the restaurant connected an e-mail provider.
  const emailConnected = Boolean(await messagingFor(prisma, ctx.organizationId, "EMAIL").catch(() => null));
  const guestEmail = normalizeEmail(order.customer?.email);
  const hasPrinter = (await prisma.printer.count({ where: { organizationId: ctx.organizationId, outletId: order.outletId, role: { in: ["RECEIPT", "BOTH"] }, active: true } })) > 0;
  const thermal = await thermalBillDoc(prisma, ctx, bill, order.outletId);
  const label = bill.kind === "RECEIPT" ? "Printed receipt" : "Printed bill";
  return (
    <main className="min-h-screen bg-ink-100 py-6 print:bg-white print:py-0">
      {autoPrint && <AutoPrint back={back} />}
      <div className="mx-auto mb-4 flex max-w-md items-center justify-between gap-2 px-4 print:hidden">
        <a href="/pos" className="text-sm font-medium text-brand-700 hover:underline">← Back to POS</a>
        <div className="flex items-start gap-2">
          {emailConnected && <EmailBillButton orderId={orderId} guestEmail={guestEmail ? maskEmail(guestEmail) : null} />}
          {hasPrinter && <PrinterActions orderId={orderId} />}
          <PrintButton label={bill.kind === "RECEIPT" ? "Print receipt" : "Print bill"} />
        </div>
      </div>
      {/* The paper copy: exactly what the bill printer prints. */}
      <ThermalBill lines={thermal.lines} chars={thermal.chars} paperWidthMm={thermal.paperWidthMm} label={label} />
      {/* Full details for the screen (payments, fulfilment, invoice data); not printed. */}
      <div className="mx-auto mt-6 max-w-md rounded-lg shadow-sm print:hidden">
        <h2 className="mb-2 px-1 text-sm font-semibold text-ink-700">Bill details</h2>
        <BillView bill={bill} />
      </div>
    </main>
  );
}
