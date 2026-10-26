import { prisma } from "@/server/db/client";
import { requireShell } from "@/lib/auth/shell";
import { getPaymentAck } from "@/server/services/bill";
import { ForbiddenError, NotFoundError, ValidationError } from "@/server/db/scope";
import { ForbiddenPage } from "@/components/ui/States";
import { PaymentAckView } from "@/features/billing/PaymentAckView";
import { PrintButton } from "@/features/billing/PrintButton";
import { PrinterActions } from "@/features/billing/PrinterActions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Payment acknowledgment — RESTORA" };

const RECEIPT_PAGE_CSS = "@page { margin: 2mm 3mm; }";

/** Printable acknowledgment of one payment towards a bill (a share or a part payment). Same rules as GET /api/payments/:id/acknowledgment. */
export default async function PosPaymentAckPage({ params }: { params: Promise<{ paymentId: string }> }) {
  const { paymentId } = await params;
  const { ctx } = await requireShell(`/pos/payment/${paymentId}`);
  let ack;
  try {
    ack = await getPaymentAck(prisma, ctx, paymentId);
  } catch (e) {
    if (e instanceof NotFoundError || e instanceof ForbiddenError) return <ForbiddenPage title="Payment not available" reason="This payment doesn't exist or isn't at an outlet you can access." />;
    if (e instanceof ValidationError) return <ForbiddenPage title="Nothing to acknowledge" reason={e.message} />;
    throw e;
  }
  const order = await prisma.order.findUniqueOrThrow({ where: { id: ack.orderId }, select: { outletId: true } });
  const hasPrinter = (await prisma.printer.count({ where: { organizationId: ctx.organizationId, outletId: order.outletId, role: { in: ["RECEIPT", "BOTH"] }, active: true } })) > 0;
  return (
    <main className="min-h-screen bg-ink-100 py-6 print:bg-paper print:py-0">
      <style>{RECEIPT_PAGE_CSS}</style>
      <div className="mx-auto mb-4 flex max-w-md items-center justify-between gap-2 px-4 print:hidden">
        <a href="/pos" className="text-sm font-medium text-brand-700 hover:underline">← Back to POS</a>
        <div className="flex items-start gap-2">
          {hasPrinter && <PrinterActions orderId={ack.orderId} endpoint={`/api/print/payments/${paymentId}/acknowledgment`} />}
          <PrintButton label="Print acknowledgment" />
        </div>
      </div>
      <div className="mx-auto max-w-md rounded-lg shadow-sm print:shadow-none">
        <PaymentAckView ack={ack} />
      </div>
    </main>
  );
}
