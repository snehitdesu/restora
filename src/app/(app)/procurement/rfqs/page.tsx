import { gated } from "@/lib/auth/gate";
import { RfqList } from "@/features/backoffice/rfq";

export const dynamic = "force-dynamic";
export const metadata = { title: "Requests for quotation — RESTORA" };

export default function Page() {
  return gated("/procurement/rfqs", () => <RfqList />);
}
