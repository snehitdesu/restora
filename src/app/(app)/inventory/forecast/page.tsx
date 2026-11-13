import { gated } from "@/lib/auth/gate";
import { ForecastScreen } from "@/features/backoffice/forecast";

export const dynamic = "force-dynamic";
export const metadata = { title: "Demand forecast — RESTORA" };

export default function Page() {
  return gated("/inventory/forecast", () => <ForecastScreen />);
}
