import { gated } from "@/lib/auth/gate";
import { DaySummaryScreen } from "@/features/backoffice/daySummary";

export const dynamic = "force-dynamic";
export const metadata = { title: "Day summary — RESTORA" };

export default function Page() {
  return gated("/reports/day-summary", () => <DaySummaryScreen />);
}
