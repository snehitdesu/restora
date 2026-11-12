"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { api } from "@/lib/api/client";
import { Button } from "@/components/ui/Button";
import { PasswordInput, FormAlert, PASSWORD_HINT, passwordErrorMessage, readFields, focusFirstEmpty, inputClass } from "@/components/auth/PasswordFields";

/** A reset code is the token of a link: 43 URL-safe characters. A pasted link is accepted too. */
function codeFrom(input: string): string | null {
  const s = input.trim();
  const fromLink = /#token=([A-Za-z0-9_-]{43})(?![A-Za-z0-9_-])/.exec(s)?.[1];
  if (fromLink) return fromLink;
  const bare = s.replace(/\s+/g, "");
  return /^[A-Za-z0-9_-]{43}$/.test(bare) ? bare : null;
}

export function SetPasswordForm() {
  const [token, setToken] = useState<string | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [doneEmail, setDoneEmail] = useState<string | null>(null);

  useEffect(() => {
    const t = new URLSearchParams(window.location.hash.slice(1)).get("token");
    setToken(t || null);
    // Drop the token from the address bar / history once it is held in memory.
    if (t) window.history.replaceState(null, "", window.location.pathname);
  }, []);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy || !token) return;
    const entered = readFields(e.currentTarget, "new-password", "confirm-password");
    if (Object.values(entered).some((v) => !v)) {
      setError("Choose a password and repeat it");
      focusFirstEmpty(entered);
      return;
    }
    if (entered["new-password"] !== entered["confirm-password"]) return setError("The passwords do not match");
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ email: string }>("/api/auth/password/complete", { method: "POST", body: { token, password: entered["new-password"] } });
      setDoneEmail(res.email);
    } catch (err) {
      setError(passwordErrorMessage(err));
      setBusy(false);
    }
  }

  if (token === undefined) return null;
  if (doneEmail) {
    return (
      <div className="space-y-4">
        <FormAlert tone="success">Password set for {doneEmail}. You can now sign in.</FormAlert>
        <Link href="/login" className="block text-center text-sm font-medium text-brand-700 hover:underline">Go to sign in</Link>
      </div>
    );
  }
  if (!token) {
    // No link was opened: the person holds a reset code (from a reset email read on another device, or from a manager).
    const useCode = (e: React.FormEvent<HTMLFormElement>) => {
      e.preventDefault();
      const code = codeFrom(readFields(e.currentTarget, "reset-code")["reset-code"] ?? "");
      if (!code) return setError("That is not a complete reset code. Paste the whole code, or the whole link, from your email or from the person who issued it.");
      setError(null);
      setToken(code);
    };
    return (
      <form method="post" onSubmit={useCode} className="space-y-4" noValidate>
        <div>
          <label htmlFor="reset-code" className="block text-sm font-medium text-ink-700">Reset code or link</label>
          <textarea id="reset-code" name="reset-code" rows={3} spellCheck={false} autoComplete="off" required className={`${inputClass} h-auto py-2.5 font-mono text-[13px] leading-5`} />
          <p className="mt-1 text-xs text-ink-500">Paste the reset code from your password reset email, or the link the owner or an administrator gave you. It works once.</p>
        </div>
        {error && <FormAlert>{error}</FormAlert>}
        <Button type="submit" variant="primary" size="lg" className="w-full">Continue</Button>
        <Link href="/login" className="block text-center text-sm font-medium text-brand-700 hover:underline">Back to sign in</Link>
      </form>
    );
  }
  return (
    <form method="post" onSubmit={submit} className="space-y-4" noValidate>
      <PasswordInput id="new-password" label="New password" autoComplete="new-password" hint={PASSWORD_HINT} />
      <PasswordInput id="confirm-password" label="Repeat new password" autoComplete="new-password" />
      {error && <FormAlert>{error}</FormAlert>}
      <Button type="submit" variant="primary" size="lg" className="w-full" loading={busy}>
        Set password
      </Button>
    </form>
  );
}
