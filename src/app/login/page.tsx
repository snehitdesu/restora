import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentContext } from "@/server/auth/current-user";
import { safeReturnPath } from "@/constants/auth";
import { AuthShell } from "@/components/layout/AuthShell";
import { GOOGLE_ERROR_MESSAGES, googleSignInAvailable, type GoogleSignInError } from "@/server/auth/google";
import { googleDesktopAvailable } from "@/server/auth/googleDesktop";
import { LoginForm } from "./LoginForm";

export const dynamic = "force-dynamic";
export const metadata = { title: "Sign in — RESTORA" };

/** "?error=google_<kind>" from the Google callback → one friendly sentence (unknown values show nothing). */
function googleNotice(error: string | undefined): string | null {
  if (!error?.startsWith("google_")) return null;
  const kind = error.slice("google_".length) as GoogleSignInError;
  return Object.prototype.hasOwnProperty.call(GOOGLE_ERROR_MESSAGES, kind) ? GOOGLE_ERROR_MESSAGES[kind] : null;
}

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string; error?: string }> }) {
  const { next, error } = await searchParams;
  if (await getCurrentContext()) redirect(safeReturnPath(next));
  return (
    <AuthShell
      title="Sign in"
      subtitle="to your restaurant workspace"
      help={
        <>
          New to RESTORA? Ask your restaurant owner to add you, or{" "}
          <Link href="/" className="font-medium text-brand-700 hover:text-brand-800 hover:underline">
            see what RESTORA does
          </Link>
          .
        </>
      }
    >
      <LoginForm next={next} google={googleSignInAvailable() || googleDesktopAvailable()} desktop={googleDesktopAvailable()} notice={googleNotice(error)} />
    </AuthShell>
  );
}
