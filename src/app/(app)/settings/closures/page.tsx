import { gated } from "@/lib/auth/gate";
import { OperatingCalendarScreen } from "@/features/backoffice/operatingCalendar";

export const dynamic = "force-dynamic";
export const metadata = { title: "Operating calendar — RESTORA" };

export default function Page() {
  return gated("/settings/closures", () => <OperatingCalendarScreen />);
}
