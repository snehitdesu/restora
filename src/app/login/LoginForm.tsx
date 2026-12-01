"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api, ApiError, describeError } from "@/lib/api/client";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { authInput, authLabel } from "@/components/layout/AuthShell";
import { safeReturnPath } from "@/constants/auth";

/** Only same-origin relative paths are allowed as a post-login destination (no open redirect). */
export function safeNext(next: string | null | undefined): string {
  return safeReturnPath(next);
}

/** An email address, or a mobile number (10–15 digits, optional +, spaces or dashes). Mirrors the server's rule. */
const GOOGLE_NOT_SET_UP = "Sign in with Google is not set up for this restaurant workspace. Use your email and password.";

export function looksLikeIdentifier(v: string): boolean {
  const s = v.trim();
  if (s.includes("@")) return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
  const digits = s.replace(/\D/g, "");
  return /^\+?[\d\s().-]{10,20}$/.test(s) && digits.length >= 10 && digits.length <= 15;
}

/** Google's sign-in mark (its four brand colours), used as Google's branding guidelines ask. */
function GoogleMark() {
  return (
    <svg viewBox="0 0 48 48" className="h-5 w-5" aria-hidden focusable="false">
      <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.9 1.2 8 3.1l5.7-5.7C34.1 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
      <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.9 1.2 8 3.1l5.7-5.7C34.1 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
    </svg>
  );
}

/**
 * Sign-in in two short steps, like the leading restaurant POS products:
 *  1. "Email address or mobile number" → Continue (no server call: this step never reveals whether an account exists);
 *  2. the password, with the chosen address shown and a "Change" link;
 *  3. only for someone who turned on two-step sign-in: the 6-digit code from their app (or a backup code).
 * Below step 1: "or" → Sign in with Google (only when this workspace has it set up).
 * Password managers still see one username field and one password field in the same form.
 */
/** The exe's bridge to the system browser (preload/app.ts), present only inside the desktop app. */
type DesktopBridge = { openGoogleSignIn?: (url: string) => Promise<unknown> };
const desktopBridge = (): DesktopBridge | undefined => (typeof window === "undefined" ? undefined : (window as unknown as { aharosDesktop?: DesktopBridge }).aharosDesktop);

export function LoginForm({ next, google = false, notice, desktop = false, codeStep = false }: { next?: string; google?: boolean; notice?: string | null; desktop?: boolean; codeStep?: boolean }) {
  const [googleBusy, setGoogleBusy] = useState(false);
  const router = useRouter();
  // codeStep: back from Google with two-step sign-in on (the challenge is in an httpOnly cookie).
  const [step, setStep] = useState<"identify" | "password" | "code">(codeStep ? "code" : "identify");
  const [challenge, setChallenge] = useState<string | null>(null);
  const [identifier, setIdentifier] = useState("");
  const [error, setError] = useState<string | null>(notice ?? null);
  const [missing, setMissing] = useState<{ identifier?: string; password?: boolean }>({});
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const identifierRef = useRef<HTMLInputElement>(null);

  function continueToPassword(value: string) {
    if (!value.trim()) {
      setMissing({ identifier: "Enter your email address or mobile number." });
      identifierRef.current?.focus();
      return;
    }
    if (!looksLikeIdentifier(value)) {
      setMissing({ identifier: "That doesn't look like an email address or a 10-digit mobile number." });
      identifierRef.current?.focus();
      return;
    }
    setIdentifier(value.trim());
    setMissing({});
    setError(null);
    setStep("password");
    // The password field mounts on the next render.
    requestAnimationFrame(() => document.getElementById("password")?.focus());
  }

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    // Read what is in the fields, not React state: text typed before the page finished
    // hydrating never reached an onChange handler but is still on screen.
    const entered = new FormData(e.currentTarget);
    const id = String(entered.get("email") ?? "");
    if (step === "identify") {
      // A password manager may have filled both fields at once: then sign in straight away.
      const filledPassword = String(entered.get("password") ?? "");
      if (filledPassword && looksLikeIdentifier(id)) {
        setIdentifier(id.trim());
        setStep("password");
        return signIn(id.trim(), filledPassword);
      }
      return continueToPassword(id);
    }
    if (step === "code") {
      const code = String(entered.get("code") ?? "").trim();
      if (!code) {
        setMissing({ password: true });
        document.getElementById("code")?.focus();
        return;
      }
      return verifyCode(code);
    }
    const password = String(entered.get("password") ?? "");
    if (!password) {
      setMissing({ password: true });
      document.getElementById("password")?.focus();
      return;
    }
    return signIn(identifier || id, password);
  }

  async function signIn(email: string, password: string) {
    setMissing({});
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ twoFactorRequired?: boolean; challenge?: string }>("/api/auth/login", { method: "POST", body: { email, password } });
      if (r?.twoFactorRequired && r.challenge) {
        setChallenge(r.challenge);
        setStep("code");
        setBusy(false);
        requestAnimationFrame(() => document.getElementById("code")?.focus());
        return;
      }
      await finishSignIn();
    } catch (err) {
      // On the sign-in form a 401 means bad credentials, not an expired session.
      // The server's one generic message (AUTH-08: never says which part was wrong).
      setError(err instanceof ApiError && err.kind === "unauthorized" ? err.message || "Invalid email or password" : describeError(err));
      setBusy(false);
    }
  }

  async function verifyCode(code: string) {
    setMissing({});
    setBusy(true);
    setError(null);
    try {
      await api("/api/auth/login/code", { method: "POST", body: challenge ? { challenge, code } : { code } });
      await finishSignIn();
    } catch (err) {
      const message = err instanceof ApiError && err.kind === "unauthorized" ? err.message : describeError(err);
      setError(message);
      // Too many wrong codes or too long: back to the password.
      if (err instanceof ApiError && /has ended/.test(err.message)) {
        setChallenge(null);
        setStep(identifier ? "password" : "identify");
      }
      setBusy(false);
    }
  }

  async function finishSignIn() {
    // The server accepted the sign-in; make sure this browser kept the session
    // cookie before navigating (a dropped cookie would bounce back here silently).
    try {
      await api("/api/auth/me");
    } catch (err) {
      if (err instanceof ApiError && err.kind === "unauthorized") {
        setError("Your password was accepted, but this browser did not keep the sign-in cookie. Open RESTORA at its https:// address and allow cookies for this site.");
        setBusy(false);
        return;
      }
      throw err;
    }
    router.replace(safeNext(next));
    router.refresh();
  }

  const googleHref = `/api/auth/google/start${next ? `?next=${encodeURIComponent(safeNext(next))}` : ""}`;

  /**
   * Inside the exe: Google opens in the system browser; this window waits (up to 3 minutes) for the browser to finish,
   * then the server hands the session to THIS window. Nothing is sent to Google from the window itself.
   */
  async function signInWithGoogleInApp() {
    setError(null);
    setGoogleBusy(true);
    try {
      const bridge = desktopBridge();
      if (!bridge?.openGoogleSignIn) throw new Error("Sign in with Google needs the RESTORA desktop app");
      const started = await fetch("/api/auth/google/desktop/start", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ next: safeNext(next) }), credentials: "same-origin" });
      const body = (await started.json().catch(() => ({}))) as { ok?: boolean; url?: string; state?: string; error?: string };
      if (!started.ok || !body.ok || !body.url || !body.state) throw new Error(body.error === "not_configured" ? GOOGLE_NOT_SET_UP : "Google sign-in could not start. Use your email and password.");
      await bridge.openGoogleSignIn(body.url);
      const deadline = Date.now() + 3 * 60_000;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 1500));
        const polled = await fetch("/api/auth/google/desktop/status", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ state: body.state }), credentials: "same-origin" });
        const s = (await polled.json().catch(() => ({}))) as { status?: string; next?: string };
        if (s.status === "ready") {
          router.replace(safeNext(s.next ?? next));
          router.refresh();
          return;
        }
        if (s.status === "expired") break;
      }
      setError("Google sign-in did not finish in time. Try again, or use your email and password.");
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : "Google sign-in did not work. Use your email and password.");
    } finally {
      setGoogleBusy(false);
    }
  }

  return (
    // method="post": if the form is submitted before hydration (slow device), the browser must not put the
    // credentials in the URL (history, proxies, Referer) — a POST to /login just re-renders this page.
    <div>
      <form method="post" onSubmit={submit} className="space-y-5" noValidate>
        {step === "identify" ? (
          <div>
            <label htmlFor="email" className={authLabel}>Email address or mobile number</label>
            <input
              ref={identifierRef}
              id="email"
              name="email"
              type="text"
              inputMode="email"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              autoFocus
              required
              defaultValue={identifier}
              placeholder="you@cafe.com or 98765 43210"
              onChange={() => missing.identifier && setMissing({})}
              aria-invalid={missing.identifier ? true : undefined}
              aria-describedby={missing.identifier ? "email-missing" : undefined}
              className={authInput}
            />
            {missing.identifier && <p id="email-missing" className="mt-1.5 text-[13px] text-bad-700">{missing.identifier}</p>}
            <div className="mt-2.5 flex justify-end">
              <Link href="/forgot-password" className="rounded text-sm font-medium text-brand-700 hover:text-brand-800 hover:underline">
                Forgot password?
              </Link>
            </div>
            {/* Kept for password managers that fill both fields on the first screen; never shown. */}
            <input type="password" name="password" autoComplete="current-password" tabIndex={-1} aria-hidden className="sr-only" />
          </div>
        ) : step === "code" ? (
          <div>
            <label htmlFor="code" className={authLabel}>Code from your authenticator app</label>
            <input
              id="code"
              name="code"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={24}
              placeholder="123 456"
              onChange={() => missing.password && setMissing({})}
              aria-invalid={missing.password || undefined}
              aria-describedby="code-help"
              className={authInput}
            />
            <p id="code-help" className="mt-1.5 text-[13px] text-ink-600">
              {missing.password ? <span className="text-bad-700">Enter the 6-digit code. </span> : null}
              Two-step sign-in is on for {identifier || "your account"}. Open your authenticator app and type the 6 digits it shows for RESTORA. Lost your phone? Type one of your backup codes instead.
            </p>
            <div className="mt-2.5 flex justify-end">
              <button
                type="button"
                onClick={() => {
                  setChallenge(null);
                  setStep(identifier ? "password" : "identify");
                  setError(null);
                  setMissing({});
                }}
                className="rounded text-sm font-medium text-brand-700 hover:text-brand-800 hover:underline"
              >
                Back
              </button>
            </div>
          </div>
        ) : (
          <>
            <div>
              <span className={authLabel}>Signing in as</span>
              <div className="mt-1.5 flex items-center gap-2 rounded-xl border border-ink-200 bg-ink-50/60 py-1.5 pl-3 pr-1.5">
                <Icon name="user" className="h-4 w-4 shrink-0 text-ink-500" />
                {/* read-only so password managers keep pairing it with the password below */}
                <input
                  id="email"
                  name="email"
                  type="text"
                  autoComplete="username"
                  readOnly
                  value={identifier}
                  aria-label="Email address or mobile number"
                  className="min-w-0 flex-1 truncate bg-transparent text-[15px] font-medium text-ink-900 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => {
                    setStep("identify");
                    setError(null);
                    setMissing({});
                    requestAnimationFrame(() => identifierRef.current?.focus());
                  }}
                  className="min-h-11 shrink-0 rounded-lg px-3 text-sm font-medium text-brand-700 hover:bg-brand-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500"
                >
                  Change
                </button>
              </div>
            </div>
            <div>
              <label htmlFor="password" className={authLabel}>Password</label>
              <div className="relative mt-1.5">
                <input
                  id="password"
                  name="password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="current-password"
                  required
                  onChange={() => missing.password && setMissing({})}
                  aria-invalid={missing.password || undefined}
                  aria-describedby={missing.password ? "password-missing" : undefined}
                  className={`${authInput} !mt-0 pr-20`}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-pressed={showPassword}
                  aria-controls="password"
                  className="absolute right-1.5 top-1/2 min-h-10 -translate-y-1/2 rounded-lg px-3 text-sm font-medium text-ink-500 hover:bg-ink-100 hover:text-ink-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500"
                >
                  {showPassword ? "Hide" : "Show"}
                </button>
              </div>
              {missing.password && <p id="password-missing" className="mt-1.5 text-[13px] text-bad-700">Enter your password.</p>}
              <div className="mt-2.5 flex justify-end">
                <Link href="/forgot-password" className="rounded text-sm font-medium text-brand-700 hover:text-brand-800 hover:underline">
                  Forgot password?
                </Link>
              </div>
            </div>
          </>
        )}

        {error && (
          <p role="alert" className="flex items-start gap-2 rounded-xl border border-bad-100 bg-bad-50 px-3.5 py-2.5 text-sm text-bad-700">
            <Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{error}</span>
          </p>
        )}

        <Button type="submit" variant="primary" size="lg" className="!h-12 w-full rounded-xl text-base aria-busy:!cursor-wait aria-busy:!bg-action-brand-hover aria-busy:!text-white" loading={busy}>
          {step === "identify" ? "Continue" : step === "code" ? (busy ? "Checking…" : "Verify and sign in") : busy ? "Signing in…" : "Sign in"}
        </Button>
      </form>

      {step === "identify" && google && (
        <>
          <div className="my-6 flex items-center gap-3 text-sm text-ink-400" aria-hidden>
            <span className="h-px flex-1 bg-ink-200" />
            or
            <span className="h-px flex-1 bg-ink-200" />
          </div>
          {desktop ? (
            <button
              type="button"
              onClick={signInWithGoogleInApp}
              disabled={googleBusy}
              aria-busy={googleBusy || undefined}
              className="flex h-12 w-full items-center justify-center gap-3 rounded-xl border border-ink-300 bg-paper text-base font-medium text-ink-800 transition-colors duration-150 hover:border-ink-400 hover:bg-ink-50 disabled:cursor-wait disabled:opacity-70 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500"
            >
              <GoogleMark />
              {googleBusy ? "Finish in your browser…" : "Sign in with Google"}
            </button>
          ) : (
            <a
              href={googleHref}
              className="flex h-12 w-full items-center justify-center gap-3 rounded-xl border border-ink-300 bg-paper text-base font-medium text-ink-800 transition-colors duration-150 hover:border-ink-400 hover:bg-ink-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500"
            >
              <GoogleMark />
              Sign in with Google
            </a>
          )}
        </>
      )}
    </div>
  );
}
