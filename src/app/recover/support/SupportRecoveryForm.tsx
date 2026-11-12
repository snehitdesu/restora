"use client";

import { useState } from "react";
import Link from "next/link";
import { api, describeError } from "@/lib/api/client";
import { Button } from "@/components/ui/Button";
import { PasswordInput, FormAlert, PASSWORD_HINT, passwordErrorMessage, readFields, focusFirstEmpty, inputClass, useHydrated } from "@/components/auth/PasswordFields";

type Issued = { requestCode: string; expiresAt: string };
type Done = { email: string; sessionsRevoked: number; notice: "sent" | "not_verified" | "not_configured" };

/**
 * Two steps on one page. "request" asks for a request code (nothing about the
 * account changes); "authorize" takes the authorization code support sent back
 * and the new password. Someone who already holds an authorization code can go
 * straight to the second step.
 */
export function SupportRecoveryForm() {
  const [step, setStep] = useState<"request" | "authorize">("request");
  const [email, setEmail] = useState("");
  const [issued, setIssued] = useState<Issued | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Done | null>(null);
  const hydrated = useHydrated();

  async function request(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const entered = readFields(e.currentTarget, "email");
    const value = entered.email.trim();
    if (!value) {
      setError("Enter the email address of the owner account");
      focusFirstEmpty(entered);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      setIssued(await api<Issued>("/api/auth/recovery/assisted/request", { method: "POST", body: { email: value } }));
      setEmail(value);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  async function authorize(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const entered = readFields(e.currentTarget, "email", "authorization-code", "new-password", "confirm-password");
    if (Object.values(entered).some((v) => !v.trim())) {
      setError("Fill in the owner email, the authorization code from RESTORA support and the new password twice");
      focusFirstEmpty(entered);
      return;
    }
    if (entered["new-password"] !== entered["confirm-password"]) return setError("The new passwords do not match");
    setBusy(true);
    setError(null);
    try {
      setDone(await api<Done>("/api/auth/recovery/assisted/complete", { method: "POST", body: { email: entered.email.trim(), authorization: entered["authorization-code"], newPassword: entered["new-password"] } }));
    } catch (err) {
      setError(passwordErrorMessage(err));
      setBusy(false);
    }
  }

  async function copy() {
    if (!issued) return;
    try {
      await navigator.clipboard.writeText(issued.requestCode);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  if (done) {
    return (
      <div className="space-y-4">
        <FormAlert tone="success">Password changed for {done.email}. Every session was signed out and the authorization can not be used again.</FormAlert>
        <p className="text-sm text-ink-600">Sign in, then open Account security and generate recovery codes so you can recover on your own next time. Any earlier recovery codes no longer work.</p>
        {done.notice !== "sent" && (
          <p className="text-sm text-ink-600">
            {done.notice === "not_verified" ? "No notification email was sent: this account's email address is not confirmed." : "No notification email was sent: email delivery is not set up."}
          </p>
        )}
        <Link href="/login" className="block text-center text-sm font-medium text-brand-700 hover:underline">Go to sign in</Link>
      </div>
    );
  }

  if (step === "request" && issued) {
    return (
      <div className="space-y-4">
        <FormAlert tone="info">Send this request code to RESTORA support. Nothing about the account has changed.</FormAlert>
        <div>
          <p className="text-sm font-medium text-ink-700">Request code</p>
          <p data-testid="recovery-request-code" className="mt-1.5 select-all break-all rounded-lg border border-ink-300 bg-paper px-3.5 py-3 font-mono text-[15px] tracking-wider text-ink-900">{issued.requestCode}</p>
          <p className="mt-1 text-xs text-ink-500">Valid until {new Date(issued.expiresAt).toLocaleString()}.</p>
        </div>
        <ol className="list-decimal space-y-1 pl-5 text-sm text-ink-600">
          <li>Write the code down or copy it. It is shown only now.</li>
          <li>Contact RESTORA support and give them the code and the owner email. They will check that you are the owner.</li>
          <li>Support sends back an authorization code. Enter it here to choose a new password.</li>
        </ol>
        <p className="text-xs text-ink-500">If the email does not belong to an owner account, support can not authorize the code.</p>
        <div className="flex gap-2">
          <Button type="button" className="flex-1" onClick={copy}>{copied ? "Copied" : "Copy code"}</Button>
          <Button type="button" variant="primary" className="flex-1" onClick={() => { setStep("authorize"); setError(null); }}>I have an authorization code</Button>
        </div>
      </div>
    );
  }

  if (step === "request") {
    return (
      <div className="space-y-4">
        <form method="post" onSubmit={request} className="space-y-4" noValidate>
          <div>
            <label htmlFor="email" className="block text-sm font-medium text-ink-700">Owner email</label>
            <input id="email" name="email" type="email" autoComplete="username" required className={inputClass} />
          </div>
          {error && <FormAlert>{error}</FormAlert>}
          <Button type="submit" variant="primary" size="lg" className="w-full" loading={busy} disabled={!hydrated}>Get a request code</Button>
        </form>
        <p className="text-xs text-ink-500">You will get a code to send to RESTORA support. Support checks that you are the owner and sends back an authorization code. Your restaurant data is not changed.</p>
        <button type="button" onClick={() => { setStep("authorize"); setError(null); }} className="block w-full text-center text-sm font-medium text-brand-700 hover:underline">I already have an authorization code</button>
        <Link href="/recover" className="block text-center text-sm font-medium text-brand-700 hover:underline">I have a recovery code instead</Link>
      </div>
    );
  }

  return (
    <form method="post" onSubmit={authorize} className="space-y-4" noValidate>
      <div>
        <label htmlFor="email" className="block text-sm font-medium text-ink-700">Owner email</label>
        <input id="email" name="email" type="email" autoComplete="username" defaultValue={email} required className={inputClass} />
      </div>
      <div>
        <label htmlFor="authorization-code" className="block text-sm font-medium text-ink-700">Authorization code from RESTORA support</label>
        <textarea id="authorization-code" name="authorization-code" rows={4} autoCapitalize="characters" spellCheck={false} required
          className={`${inputClass} h-auto py-2.5 font-mono text-[13px] leading-5 tracking-wider`} />
        <p className="mt-1 text-xs text-ink-500">Paste or type it exactly. Dashes, spaces and line breaks are optional. It works once.</p>
      </div>
      <PasswordInput id="new-password" label="New password" autoComplete="new-password" hint={PASSWORD_HINT} />
      <PasswordInput id="confirm-password" label="Repeat new password" autoComplete="new-password" />
      {error && <FormAlert>{error}</FormAlert>}
      <Button type="submit" variant="primary" size="lg" className="w-full" loading={busy} disabled={!hydrated}>Recover account</Button>
      <button type="button" onClick={() => { setStep("request"); setIssued(null); setError(null); }} className="block w-full text-center text-sm font-medium text-brand-700 hover:underline">Get a new request code</button>
    </form>
  );
}
