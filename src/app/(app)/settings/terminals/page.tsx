import { gated } from "@/lib/auth/gate";
import { TerminalsScreen } from "@/features/backoffice/terminals";

export const dynamic = "force-dynamic";
export const metadata = { title: "Terminals — RESTORA" };

export default function Page() {
  return gated("/settings/terminals", () => <TerminalsScreen />);
}
