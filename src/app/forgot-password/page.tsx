import Link from "next/link";
import { AuthShell } from "@/components/layout/AuthShell";
import { FormAlert } from "@/components/auth/PasswordFields";
import { prisma } from "@/server/db/client";
import { resetRequestOutcome } from "@/server/auth/account";
import { ForgotPasswordForm } from "./ForgotPasswordForm";

// Whether reset email is set up is read from the server's environment on each request.
export const dynamic = "force-dynamic";
export const metadata = { title: "Reset password — RESTORA" };

export default async function ForgotPasswordPage() {
  const outcome = await resetRequestOutcome(prisma);
  if (outcome.delivery === "manager") {
    return (
      <AuthShell title="Reset your password" subtitle="Your owner or administrator can help you back in">
        <div className="space-y-4">
          <FormAlert tone="info">{outcome.message}</FormAlert>
          <p className="text-sm text-ink-600">The link they issue works once and lets you choose a new password. Your current password keeps working until then.</p>
          <p className="text-sm text-ink-600">Owner with saved recovery codes? <Link href="/recover" className="font-medium text-brand-700 hover:underline">Use a recovery code</Link>.</p>
          <p className="text-sm text-ink-600">Owner without codes? <Link href="/recover/support" className="font-medium text-brand-700 hover:underline">Recover with RESTORA support</Link>.</p>
          <p className="text-sm text-ink-600">Already have a reset code? <Link href="/set-password" className="font-medium text-brand-700 hover:underline">Enter a reset code</Link>.</p>
          <Link href="/login" className="block text-center text-sm font-medium text-brand-700 hover:underline">Back to sign in</Link>
        </div>
      </AuthShell>
    );
  }
  return (
    <AuthShell title="Reset your password" subtitle="Enter the email you sign in with">
      <ForgotPasswordForm />
    </AuthShell>
  );
}
