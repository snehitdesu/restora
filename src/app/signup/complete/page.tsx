import { AuthShell } from "@/components/layout/AuthShell";
import { SignupCompleteForm } from "./SignupCompleteForm";

export const metadata = { title: "Finish creating your workspace — RESTORA" };

/**
 * Landing page of the sign-up email: /signup/complete#token=…
 * The token is in the URL fragment, which browsers never send to the server (no server logs, no Referer); the form
 * posts it to /api/auth/signup/check and /api/auth/signup/complete.
 */
export default function SignupCompletePage() {
  return (
    <AuthShell title="Finish creating your workspace" subtitle="Confirm your email and choose a password">
      <SignupCompleteForm />
    </AuthShell>
  );
}
