"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { api, ApiError, describeError } from "@/lib/api/client";
import { Button } from "@/components/ui/Button";
import { FormAlert, PasswordInput, PASSWORD_HINT, passwordErrorMessage, readFields, focusFirstEmpty } from "@/components/auth/PasswordFields";
import { SIGNUP_LINK_MESSAGES, SIGNUP_STARTER_HINT, SIGNUP_STARTER_LABEL, type SignupLinkState } from "@/constants/signup";

type Checked = { state: SignupLinkState; email?: string; organizationName?: string; outletName?: string; starterDataOffered?: boolean; message?: string };
type View =
  | { kind: "checking" }
  | { kind: "ready"; email: string; organizationName: string; outletName: string; starterDataOffered: boolean }
  | { kind: "stopped"; state: Exclude<SignupLinkState, "ready">; message: string }
  | { kind: "error"; message: string }
  | { kind: "done"; organizationName: string };

const linkClass = "block text-center text-sm font-medium text-brand-700 hover:underline";

export function SignupCompleteForm() {
  const token = useRef<string | null>(null);
  const [view, setView] = useState<View>({ kind: "checking" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [starterData, setStarterData] = useState(false);

  async function check() {
    setView({ kind: "checking" });
    if (!token.current) return setView({ kind: "stopped", state: "invalid", message: SIGNUP_LINK_MESSAGES.invalid });
    try {
      const r = await api<Checked>("/api/auth/signup/check", { method: "POST", body: { token: token.current } });
      if (r.state === "ready") setView({ kind: "ready", email: r.email ?? "", organizationName: r.organizationName ?? "", outletName: r.outletName ?? "", starterDataOffered: r.starterDataOffered === true });
      else setView({ kind: "stopped", state: r.state, message: r.message ?? SIGNUP_LINK_MESSAGES[r.state] });
    } catch (err) {
      setView({ kind: "error", message: err instanceof ApiError && err.status === 429 ? `Too many attempts. Please wait ${Math.max(1, Math.ceil((err.retryAfterSeconds ?? 60) / 60))} minute(s) and try again.` : describeError(err) });
    }
  }

  useEffect(() => {
    token.current = new URLSearchParams(window.location.hash.slice(1)).get("token");
    // Drop the token from the address bar and history once it is held in memory.
    if (token.current) window.history.replaceState(null, "", window.location.pathname);
    void check();
  }, []);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy || view.kind !== "ready") return;
    const entered = readFields(e.currentTarget, "new-password", "confirm-password");
    if (Object.values(entered).some((v) => !v)) {
      setError("Choose a password and repeat it");
      focusFirstEmpty(entered);
      return;
    }
    if (entered["new-password"] !== entered["confirm-password"]) {
      setError("The passwords do not match");
      document.getElementById("confirm-password")?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      // The choice is only sent where the site offers it (the server refuses it otherwise).
      const body = view.starterDataOffered ? { token: token.current, password: entered["new-password"], starterData } : { token: token.current, password: entered["new-password"] };
      const res = await api<{ next: string }>("/api/auth/signup/complete", { method: "POST", body });
      setView({ kind: "done", organizationName: view.organizationName });
      window.location.assign(res.next || "/dashboard");
    } catch (err) {
      const state = err instanceof ApiError ? (err.details as { state?: Exclude<SignupLinkState, "ready"> } | undefined)?.state : undefined;
      if (state) setView({ kind: "stopped", state, message: err instanceof Error ? err.message : SIGNUP_LINK_MESSAGES[state] });
      else if (err instanceof ApiError && err.status === 409) setView({ kind: "error", message: err.message });
      else if (err instanceof ApiError && (err.code === "SignupStarterDataError" || (err.details as { fieldErrors?: { starterData?: string[] } } | undefined)?.fieldErrors?.starterData)) {
        // Nothing was created and the link still works: the owner can retry, or untick the starter data.
        setError(err.message);
        // After the re-render that re-enables the checkbox (it is disabled while busy).
        setTimeout(() => document.getElementById("starter-data")?.focus(), 0);
      }
      else setError(err instanceof ApiError && err.status === 429 ? `Too many attempts. Please wait ${Math.max(1, Math.ceil((err.retryAfterSeconds ?? 60) / 60))} minute(s) and try again.` : passwordErrorMessage(err));
      setBusy(false);
    }
  }

  if (view.kind === "checking") {
    return <p role="status" className="text-sm text-ink-600">Checking your link…</p>;
  }
  if (view.kind === "done") {
    return <FormAlert tone="success">{view.organizationName} is ready. Opening your workspace…</FormAlert>;
  }
  if (view.kind === "stopped") {
    return (
      <div className="space-y-4">
        <FormAlert tone={view.state === "used" ? "info" : "error"}>{view.message}</FormAlert>
        {view.state === "used" || view.state === "closed" ? (
          <Link href="/login" className={linkClass}>Go to sign in</Link>
        ) : (
          <>
            <Link href="/signup" className={linkClass}>Start again</Link>
            <Link href="/login" className={linkClass}>Go to sign in</Link>
          </>
        )}
      </div>
    );
  }
  if (view.kind === "error") {
    return (
      <div className="space-y-4">
        <FormAlert>{view.message}</FormAlert>
        <Button type="button" variant="secondary" size="lg" className="w-full" onClick={() => void check()}>Try again</Button>
        <Link href="/login" className={linkClass}>Go to sign in</Link>
      </div>
    );
  }
  return (
    <form method="post" onSubmit={submit} className="space-y-4" noValidate>
      <FormAlert tone="success">Email confirmed: {view.email}</FormAlert>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
        <dt className="text-ink-500">Restaurant</dt>
        <dd className="font-medium text-ink-900">{view.organizationName}</dd>
        <dt className="text-ink-500">First outlet</dt>
        <dd className="font-medium text-ink-900">{view.outletName}</dd>
      </dl>
      {/* Lets password managers save the new credentials under the right account. */}
      <input type="email" name="username" autoComplete="username" value={view.email} readOnly hidden />
      <PasswordInput id="new-password" label="Choose a password" autoComplete="new-password" hint={PASSWORD_HINT} />
      <PasswordInput id="confirm-password" label="Repeat the password" autoComplete="new-password" />
      {view.starterDataOffered && (
        <div className="rounded-lg border border-ink-200 p-3">
          <label htmlFor="starter-data" className="flex items-start gap-3 text-sm font-medium text-ink-900">
            <input
              id="starter-data"
              type="checkbox"
              name="starterData"
              className="mt-0.5 h-5 w-5 shrink-0 rounded border-ink-300 accent-brand-600"
              checked={starterData}
              disabled={busy}
              aria-describedby="starter-data-hint"
              onChange={(e) => setStarterData(e.target.checked)}
            />
            <span>
              {SIGNUP_STARTER_LABEL} <span className="font-normal text-ink-500">(optional)</span>
            </span>
          </label>
          <p id="starter-data-hint" className="mt-2 pl-8 text-xs leading-relaxed text-ink-600">{SIGNUP_STARTER_HINT}</p>
        </div>
      )}
      {error && <FormAlert>{error}</FormAlert>}
      {busy && starterData && (
        <p role="status" className="text-sm text-ink-600">Creating your workspace and adding the Coders&apos; Cafe data. This can take a few seconds…</p>
      )}
      <Button type="submit" variant="primary" size="lg" className="w-full" loading={busy}>
        Create workspace
      </Button>
    </form>
  );
}
