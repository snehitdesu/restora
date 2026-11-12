import Link from "next/link";
import { AuthShell } from "@/components/layout/AuthShell";
import { FormAlert } from "@/components/auth/PasswordFields";
import { supportRecoveryAvailable, SUPPORT_RECOVERY_UNAVAILABLE_MESSAGE } from "@/server/auth/assistedRecovery";
import { SupportRecoveryForm } from "./SupportRecoveryForm";

export const dynamic = "force-dynamic";
export const metadata = { title: "Owner recovery with support — RESTORA" };

/**
 * Owner recovery for an owner with no recovery codes and no reset email: a
 * request code goes to RESTORA support, and the authorization code they issue
 * after checking who is asking lets the owner choose a new password.
 */
export default function SupportRecoveryPage() {
  const footer = (
    <Link href="/login" className="mt-4 block text-center text-sm font-medium text-brand-700 hover:text-brand-800 hover:underline">
      Back to sign in
    </Link>
  );
  return (
    <AuthShell title="Recover with RESTORA support" subtitle="For an owner who has no recovery codes and cannot receive a reset email" footer={footer}>
      {supportRecoveryAvailable() ? <SupportRecoveryForm /> : <FormAlert tone="info">{SUPPORT_RECOVERY_UNAVAILABLE_MESSAGE}</FormAlert>}
    </AuthShell>
  );
}
