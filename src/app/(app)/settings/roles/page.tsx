import { gated } from "@/lib/auth/gate";
import { RolePermissionsScreen } from "@/features/backoffice/rolePermissions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Roles & permissions — RESTORA" };

export default function Page() {
  return gated("/settings/roles", () => <RolePermissionsScreen />);
}
