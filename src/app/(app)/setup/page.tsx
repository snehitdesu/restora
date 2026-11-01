import { Suspense } from "react";
import { gated } from "@/lib/auth/gate";
import { SetupScreen } from "@/features/backoffice/setup";

export const dynamic = "force-dynamic";
export const metadata = { title: "Setup — RESTORA" };

/** Owner onboarding. org.manage = the organization's OWNER (lib/auth/setupCheck.ts sends them here). */
export default function Page() {
  return gated("/setup", () => (
    <Suspense>
      <SetupScreen />
    </Suspense>
  ));
}
