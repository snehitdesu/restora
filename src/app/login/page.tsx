import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { prisma } from "@/server/db/client";
import { getCurrentContext } from "@/server/auth/current-user";
import { safeReturnPath, TERMINAL_COOKIE } from "@/constants/auth";
import { counterLockPath, PASSWORD_SIGN_IN_PARAM } from "@/server/auth/staffPin";
import { AuthShell } from "@/components/layout/AuthShell";
import { GOOGLE_ERROR_MESSAGES, googleSignInAvailable, type GoogleSignInError } from "@/server/auth/google";
import { googleDesktopAvailable } from "@/server/auth/googleDesktop";
import { LoginForm } from "./LoginForm";
import { demoSignInEnabled } from "@/server/services/demo";

export const dynamic = "force-dynamic";
export const metadata = { title: "Sign in — RESTORA" };

/** "?error=google_<kind>" from the Google callback → one friendly sentence (unknown values show nothing). */
function googleNotice(error: string | undefined): string | null {
  if (!error?.startsWith("google_")) return null;
  const kind = error.slice("google_".length) as GoogleSignInError;
  return Object.prototype.hasOwnProperty.call(GOOGLE_ERROR_MESSAGES, kind) ? GOOGLE_ERROR_MESSAGES[kind] : null;
}

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string; error?: string; step?: string; [PASSWORD_SIGN_IN_PARAM]?: string }> }) {
  const params = await searchParams;
  const { next, error } = params;
  if (await getCurrentContext()) redirect(safeReturnPath(next));
  // An enrolled counter resumes with a staff PIN, not the password form (staffPin.counterLockPath), unless the person
  // asked for the password form or a sign-in notice must be shown.
  if (params[PASSWORD_SIGN_IN_PARAM] !== "1" && !error && params.step !== "code") {
    const lock = await counterLockPath(prisma, (await cookies()).get(TERMINAL_COOKIE)?.value, next);
    if (lock) redirect(lock);
  }
  return (
    <AuthShell
      title="Sign in"
      subtitle="to your restaurant workspace"
      help={
        <>
          New to RESTORA? Staff: ask your restaurant owner to add you, or{" "}
          <Link href="/" className="font-medium text-brand-700 hover:text-brand-800 hover:underline">
            see what RESTORA does
          </Link>
          .
        </>
      }
      footer={
        // A hosted site only: RESTORA Desktop is one restaurant's own computer, where sign-up never applies.
        process.env.AHAROS_DESKTOP === "1" ? undefined : (
          <>
          <p className="mt-5 text-center text-sm text-ink-600">
            Opening a new restaurant?{" "}
            <Link href="/signup" className="font-semibold text-brand-700 hover:text-brand-800 hover:underline">
              Create a restaurant workspace
            </Link>
          </p>
          {demoSignInEnabled() && (
            <p className="mt-2 text-center text-sm text-ink-600">
              Just looking?{" "}
              <Link href="/demo" className="font-semibold text-brand-700 hover:text-brand-800 hover:underline">Try the live demo</Link>
            </p>
          )}
          </>
        )
      }
    >
      <LoginForm next={next} google={googleSignInAvailable() || googleDesktopAvailable()} desktop={googleDesktopAvailable()} notice={googleNotice(error)} codeStep={params.step === "code"} />
    </AuthShell>
  );
}
