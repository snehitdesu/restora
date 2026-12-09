import { gated } from "@/lib/auth/gate";
import { DiscountReportScreen } from "@/features/backoffice/discountReport";

export const dynamic = "force-dynamic";
export const metadata = { title: "Discounts — RESTORA" };

export default function Page() {
  return gated("/reports/discounts", () => <DiscountReportScreen />);
}
