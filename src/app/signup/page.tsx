import Link from "next/link";
import { redirect } from "next/navigation";
import { AuthShell } from "@/components/layout/AuthShell";
import { getCurrentContext } from "@/server/auth/current-user";
import { signupAvailability } from "@/server/auth/ownerSignup";
import { SignupForm } from "./SignupForm";
import { SignupNotOpen } from "./SignupNotOpen";

// The operator's switch and the email settings are read on each request.
export const dynamic = "force-dynamic";
export const metadata = { title: "Create a restaurant workspace — RESTORA" };

/**
 * /signup: a new restaurant's owner creates a RESTORA workspace. Open only when the operator set RESTORA_SIGNUP_ENABLED
 * and the site can email the confirmation link; otherwise a closed / temporarily-unavailable page, never a broken form.
 */
export default async function SignupPage() {
  if (await getCurrentContext()) redirect("/dashboard");
  const availability = signupAvailability();
  return (
    <AuthShell
      title="Create a restaurant workspace"
      subtitle={availability === "open" ? "For a restaurant that is new to RESTORA" : undefined}
      help={
        <>
          Already use RESTORA?{" "}
          <Link href="/login" className="font-medium text-brand-700 hover:text-brand-800 hover:underline">Sign in</Link>. Staff are added by their
          restaurant&apos;s owner, not here.
        </>
      }
    >
      {availability === "open" ? <SignupForm /> : <SignupNotOpen reason={availability} />}
    </AuthShell>
  );
}
