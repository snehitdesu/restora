import { gated } from "@/lib/auth/gate";
import { ReceiptTemplatesScreen } from "@/features/backoffice/receiptTemplates";

export const dynamic = "force-dynamic";
export const metadata = { title: "Receipt templates — RESTORA" };

export default function Page() {
  return gated("/settings/receipts", () => <ReceiptTemplatesScreen />);
}
