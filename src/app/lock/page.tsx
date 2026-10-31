import { AuthShell } from "@/components/layout/AuthShell";
import { PinLockScreen } from "@/features/pos/components/PinLockScreen";

export const dynamic = "force-dynamic";
export const metadata = { title: "Locked — RESTORA" };

/**
 * Shared-till lock screen (docs/staff-pin-login.md). Public page: the browser's terminal cookie, not a session,
 * decides what it shows. A signed-in person who lands here on purpose (the Lock button) has already had their
 * session ended by /api/auth/pin/lock.
 */
export default async function LockPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next } = await searchParams;
  return (
    <AuthShell title="Till locked" subtitle="Pick your name and enter your PIN to continue." help="Lost your PIN? A manager can reset it from Staff.">
      <PinLockScreen next={next} />
    </AuthShell>
  );
}
