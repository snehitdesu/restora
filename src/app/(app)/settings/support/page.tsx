import { gated } from "@/lib/auth/gate";
import { SupportScreen } from "@/features/backoffice/support";

export const dynamic = "force-dynamic";
export const metadata = { title: "Help & support — RESTORA" };

export default function Page() {
  return gated("/settings/support", () => <SupportScreen />);
}
