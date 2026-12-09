import { gated } from "@/lib/auth/gate";
import { SettingsHub } from "@/features/settings/SettingsHub";

export const dynamic = "force-dynamic";
export const metadata = { title: "Settings — RESTORA" };

export default function Page() {
  return gated("/settings", () => <SettingsHub />);
}
