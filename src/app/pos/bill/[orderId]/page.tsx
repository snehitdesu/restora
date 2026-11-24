import { prisma } from "@/server/db/client";
import { requireShell } from "@/lib/auth/shell";
import { getOrderBill } from "@/server/services/bill";
import { ForbiddenError, NotFoundError } from "@/server/db/scope";
import { ForbiddenPage } from "@/components/ui/States";
import { BillView } from "@/features/billing/BillView";
import { PrintButton } from "@/features/billing/PrintButton";
import { PrintBillNow } from "@/features/billing/PrintBillNow";
import { ThermalBill } from "@/features/billing/ThermalBill";
import { AutoPrint } from "@/features/billing/AutoPrint";
import { thermalBillDoc } from "@/server/services/printing";
import { EmailBillButton } from "@/features/billing/EmailBillButton";
import { messagingFor } from "@/server/services/integrations";
import { maskEmail, maskPhone, normalizeEmail, normalizePhone } from "@/integrations/messaging";
import { WhatsAppBillButton } from "@/features/billing/WhatsAppBillButton";

export const dynamic = "force-dynamic";
export const metadata = { title: "Bill — RESTORA" };

/**
 * Printable bill / receipt for one order (view, print, reprint). Same authorization as GET /api/orders/:id/bill.
 *
 * What prints is the bill in the bill printer's own format (ThermalBill: the same lines, columns and placement as the
 * automatic print); the detailed bill below it is for the screen only. `?print=1` opens the print dialog at once
 * where the outlet has no receipt printer; with one, every print goes to it silently (PrintBillNow, Owner 2026-11-22).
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
  const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId }, select: { outletId: true, customer: { select: { email: true, phone: true } } } });
  // E-mail the bill (Owner, 2026-11-19): offered only when the restaurant connected an e-mail provider.
  const emailConnected = Boolean(await messagingFor(prisma, ctx.organizationId, "EMAIL").catch(() => null));
  const guestEmail = normalizeEmail(order.customer?.email);
  // The bill on WhatsApp (2026-11-24): always offered; it opens the restaurant's own WhatsApp, no provider needed.
  const guestPhone = normalizePhone(order.customer?.phone);
  const hasPrinter = (await prisma.printer.count({ where: { organizationId: ctx.organizationId, outletId: order.outletId, role: { in: ["RECEIPT", "BOTH"] }, active: true } })) > 0;
  const thermal = await thermalBillDoc(prisma, ctx, bill, order.outletId);
  const label = bill.kind === "RECEIPT" ? "Printed receipt" : "Printed bill";
  return (
    <main className="min-h-screen bg-ink-100 py-6 print:bg-white print:py-0">
      {/* ?print=1 opens the browser dialog only where there is no receipt printer; with one, printing is silent. */}
      {autoPrint && !hasPrinter && <AutoPrint back={back} />}
      <div className="mx-auto mb-4 flex max-w-md items-center justify-between gap-2 px-4 print:hidden">
        <a href="/pos" className="text-sm font-medium text-brand-700 hover:underline">← Back to POS</a>
        <div className="flex items-start gap-2">
          <WhatsAppBillButton orderId={orderId} guestPhone={guestPhone ? maskPhone(guestPhone) : null} />
          {emailConnected && <EmailBillButton orderId={orderId} guestEmail={guestEmail ? maskEmail(guestEmail) : null} />}
          {hasPrinter ? (
            <PrintBillNow orderId={orderId} label={bill.kind === "RECEIPT" ? "Print receipt" : "Print bill"} />
          ) : (
            <PrintButton label={bill.kind === "RECEIPT" ? "Print receipt" : "Print bill"} />
          )}
        </div>
      </div>
      {hasPrinter && <p className="mx-auto -mt-2 mb-3 max-w-md px-4 text-right text-xs text-ink-500 print:hidden">Prints on the receipt printer without a dialog. <PrintButton label="Print from this browser / save PDF" variant="link" /></p>}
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
