import { gated } from "@/lib/auth/gate";
import { SalesTargetsScreen } from "@/features/backoffice/salesTargets";

export const dynamic = "force-dynamic";
export const metadata = { title: "Sales targets — RESTORA" };

export default function Page() {
  return gated("/settings/sales-targets", () => <SalesTargetsScreen />);
}
