import Link from "next/link";
import { FormAlert } from "@/components/auth/PasswordFields";
import { SIGNUP_CLOSED_MESSAGE, SIGNUP_CONTACT_EMAIL, SIGNUP_UNAVAILABLE_MESSAGE } from "@/constants/signup";

/** Shown instead of the form when the operator has not opened sign-up, or the site cannot email the link right now. */
export function SignupNotOpen({ reason }: { reason: "closed" | "unavailable" }) {
  return (
    <div className="space-y-4">
      <FormAlert tone="info">{reason === "closed" ? SIGNUP_CLOSED_MESSAGE : SIGNUP_UNAVAILABLE_MESSAGE}</FormAlert>
      <p className="text-sm text-ink-600">
        {reason === "closed" ? (
          <>
            To start using RESTORA for a new restaurant, email{" "}
            <a href={`mailto:${SIGNUP_CONTACT_EMAIL}`} className="font-medium text-brand-700 hover:underline">{SIGNUP_CONTACT_EMAIL}</a>. Already have an
            account? Sign in with it.
          </>
        ) : (
          "Your details were not saved. Come back to this page a little later and try again."
        )}
      </p>
      <Link href="/login" className="block text-center text-sm font-medium text-brand-700 hover:underline">Go to sign in</Link>
    </div>
  );
}
