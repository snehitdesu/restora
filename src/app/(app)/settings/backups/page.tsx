import { gated } from "@/lib/auth/gate";
import { BackupsScreen } from "@/features/backoffice/backups";

export const dynamic = "force-dynamic";
export const metadata = { title: "Backups — RESTORA" };

export default function Page() {
  return gated("/settings/backups", () => <BackupsScreen />);
}
