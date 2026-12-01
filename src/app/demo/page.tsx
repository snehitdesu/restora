import { notFound } from "next/navigation";
import { AuthShell } from "@/components/layout/AuthShell";
import { demoSignInEnabled } from "@/server/services/demo";
import { DemoStart } from "./DemoStart";

export const dynamic = "force-dynamic";
export const metadata = { title: "Try the demo — RESTORA" };

/** "Try the demo" (owner decision 2026-12-01): only where DEMO_SIGNIN=on (services/demo.ts). */
export default function DemoPage() {
  if (!demoSignInEnabled()) notFound();
  return (
    <AuthShell title="Try RESTORA" subtitle="in a sample café, no sign-up needed">
      <DemoStart />
    </AuthShell>
  );
}
