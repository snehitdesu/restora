"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { api, describeError } from "@/lib/api/client";
import { PIN_MAX_LENGTH, PIN_MIN_LENGTH } from "@/constants/auth";
import { Button } from "@/components/ui/Button";
import { FormAlert, inputClass, passwordErrorMessage } from "@/components/auth/PasswordFields";
import { QrCode } from "@/components/ui/QrCode";

type Status = {
  email: string;
  emailVerifiedAt: string | null;
  emailDelivery: { configured: boolean; problems: string[] };
  recovery: { eligible: boolean; remaining: number; total: number; generatedAt: string | null; activeOwners: number };
  pin?: { set: boolean; updatedAt: string | null; locked: boolean; disabled: boolean };
  authMethod?: "PASSWORD" | "PIN";
};
type Generated = { codes: string[]; generatedAt: string; notice: "sent" | "not_verified" | "not_configured" };

const fmt = (iso: string) => new Date(iso).toLocaleString();

function codesText(email: string, g: Generated): string {
  return [
    "RESTORA owner recovery codes",
    `Account: ${email}`,
    `Generated: ${g.generatedAt}`,
    "",
    "Each code works once, at /recover on this RESTORA address, to set a new password.",
    "Generating a new set makes every code below stop working.",
    "Keep this offline (printed, or on a drive you control). Do not email or message it.",
    "",
    ...g.codes.map((c, i) => `${String(i + 1).padStart(2, " ")}. ${c}`),
    "",
  ].join("\n");
}

/**
 * Set / change the till PIN (docs/staff-pin-login.md). The account password confirms it is the account holder; the
 * server refuses weak PINs (1234, 0000, 1111…), stores a bcrypt hash and audits the change without the PIN. Both
 * fields are read at submit and cleared straight after.
 */
function PinForm({ hasPin, onSaved }: { hasPin: boolean; onSaved: () => Promise<void> | void }) {
  const [open, setOpen] = useState(!hasPin);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "error" | "success"; text: string } | null>(null);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const form = e.currentTarget;
    const entered = new FormData(form);
    const pin = String(entered.get("pin") ?? "");
    const confirm = String(entered.get("pin-confirm") ?? "");
    const password = String(entered.get("pin-password") ?? "");
    if (!/^\d+$/.test(pin) || pin.length < PIN_MIN_LENGTH || pin.length > PIN_MAX_LENGTH) return setMsg({ tone: "error", text: `The PIN is ${PIN_MIN_LENGTH} to ${PIN_MAX_LENGTH} digits.` });
    if (pin !== confirm) return setMsg({ tone: "error", text: "The two PINs do not match." });
    if (!password) return setMsg({ tone: "error", text: "Enter your password to confirm." });
    setBusy(true);
    setMsg(null);
    try {
      await api("/api/auth/pin/set", { method: "POST", body: { pin, password } });
      form.reset();
      setMsg({ tone: "success", text: hasPin ? "PIN changed." : "PIN set. You can now take over an enrolled till with it." });
      setOpen(false);
      await onSaved();
    } catch (err) {
      setMsg({ tone: "error", text: passwordErrorMessage(err) });
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <div className="space-y-2.5">
        {msg && <FormAlert tone={msg.tone}>{msg.text}</FormAlert>}
        <Button type="button" variant="secondary" onClick={() => { setOpen(true); setMsg(null); }}>Change PIN</Button>
      </div>
    );
  }
  return (
    <form method="post" onSubmit={submit} className="space-y-3" noValidate autoComplete="off" data-testid="pin-form">
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label htmlFor="pin" className="block text-sm font-medium text-ink-700">New PIN</label>
          <input id="pin" name="pin" type="password" inputMode="numeric" autoComplete="off" maxLength={PIN_MAX_LENGTH} required aria-describedby="pin-hint" className={inputClass} />
        </div>
        <div>
          <label htmlFor="pin-confirm" className="block text-sm font-medium text-ink-700">Repeat PIN</label>
          <input id="pin-confirm" name="pin-confirm" type="password" inputMode="numeric" autoComplete="off" maxLength={PIN_MAX_LENGTH} required className={inputClass} />
        </div>
      </div>
      <p id="pin-hint" className="text-xs text-ink-500">{PIN_MIN_LENGTH} to {PIN_MAX_LENGTH} digits. Not 1234, repeated digits, a run, or your phone number. It only works at tills the owner has enrolled.</p>
      <div>
        <label htmlFor="pin-password" className="block text-sm font-medium text-ink-700">Your password</label>
        <input id="pin-password" name="pin-password" type="password" autoComplete="current-password" required className={inputClass} />
      </div>
      {msg && <FormAlert tone={msg.tone}>{msg.text}</FormAlert>}
      <div className="flex gap-2">
        <Button type="submit" variant="primary" loading={busy}>{hasPin ? "Change PIN" : "Set PIN"}</Button>
        {hasPin && <Button type="button" variant="secondary" onClick={() => { setOpen(false); setMsg(null); }} disabled={busy}>Cancel</Button>}
      </div>
    </form>
  );
}

type TwoFactorState = { enabled: boolean; enabledAt: string | null; backupCodesLeft: number };

/**
 * Optional two-step sign-in: after the password, a 6-digit code from an authenticator app. Turning it on shows a QR
 * code, needs a first code, and gives 8 backup codes once. Turning it off needs a code or a backup code. Every step
 * asks for the password first (the page's re-authentication prompt).
 */
function TwoFactorSection({ email }: { email: string }) {
  const [state, setState] = useState<TwoFactorState | null>(null);
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [backupCodes, setBackupCodes] = useState<string[] | null>(null);
  const [turningOff, setTurningOff] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "error" | "success"; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      setState(await api<TwoFactorState>("/api/auth/two-factor"));
    } catch (err) {
      setMsg({ tone: "error", text: describeError(err) });
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function call<T>(body: Record<string, unknown>): Promise<T | null> {
    setBusy(true);
    setMsg(null);
    try {
      return await api<T>("/api/auth/two-factor", { method: "POST", body });
    } catch (err) {
      setMsg({ tone: "error", text: describeError(err) });
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function begin() {
    const r = await call<{ secret: string; uri: string }>({ action: "begin" });
    if (r) setSetup(r);
  }
  async function confirm(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const code = String(new FormData(e.currentTarget).get("tf-code") ?? "").trim();
    if (!code) return setMsg({ tone: "error", text: "Type the 6-digit code your app shows." });
    const r = await call<{ backupCodes: string[] }>({ action: "confirm", code });
    if (r) {
      setSetup(null);
      setBackupCodes(r.backupCodes);
      await load();
    }
  }
  async function turnOff(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const code = String(new FormData(e.currentTarget).get("tf-off-code") ?? "").trim();
    if (!code) return setMsg({ tone: "error", text: "Type a code from your app, or a backup code." });
    const r = await call<{ enabled: false }>({ action: "disable", code });
    if (r) {
      setTurningOff(false);
      setMsg({ tone: "success", text: "Two-step sign-in is off. Your password alone signs you in." });
      await load();
    }
  }
  function downloadCodes() {
    if (!backupCodes) return;
    const text = ["RESTORA two-step sign-in backup codes", `Account: ${email}`, "", "Each code works once, instead of the 6-digit code, if you lose your phone.", "", ...backupCodes.map((c, i) => `${i + 1}. ${c}`), ""].join("\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
    a.download = "restora-backup-codes.txt";
    a.click();
    URL.revokeObjectURL(a.href);
  }

  return (
    <section aria-labelledby="sec-2fa" className="space-y-2.5">
      <h2 id="sec-2fa" className="text-sm font-semibold text-ink-900">Two-step sign-in</h2>
      {msg && <FormAlert tone={msg.tone}>{msg.text}</FormAlert>}
      {backupCodes ? (
        <div className="space-y-2.5">
          <FormAlert tone="success">Two-step sign-in is on. Save these backup codes now: they are shown only once.</FormAlert>
          <ol className="grid grid-cols-2 gap-1 rounded-lg border border-ink-200 bg-ink-50 p-3 font-mono text-sm" aria-label="Backup codes">
            {backupCodes.map((c) => <li key={c}>{c}</li>)}
          </ol>
          <p className="text-xs text-ink-500">Each code works once, instead of the 6-digit code, if you lose your phone. Keep them on paper or a drive you control.</p>
          <div className="flex gap-2">
            <Button type="button" variant="secondary" onClick={downloadCodes}>Download</Button>
            <Button type="button" variant="primary" onClick={() => setBackupCodes(null)}>I have saved them</Button>
          </div>
        </div>
      ) : !state ? (
        <p className="text-sm text-ink-600">Loading…</p>
      ) : state.enabled ? (
        <>
          <p className="text-sm text-ink-600">On since {fmt(state.enabledAt!)}. After your password, RESTORA asks for the 6-digit code from your authenticator app. {state.backupCodesLeft} backup code{state.backupCodesLeft === 1 ? "" : "s"} left.</p>
          {state.backupCodesLeft <= 2 && <FormAlert tone="error">You are running out of backup codes. Turn two-step sign-in off and on again to get a new set.</FormAlert>}
          {turningOff ? (
            <form onSubmit={turnOff} className="space-y-2.5" noValidate>
              <label htmlFor="tf-off-code" className="block text-sm font-medium text-ink-800">A code from your app, or a backup code</label>
              <input id="tf-off-code" name="tf-off-code" inputMode="numeric" autoComplete="one-time-code" className={inputClass} />
              <div className="flex gap-2">
                <Button type="submit" variant="danger" loading={busy}>Turn off</Button>
                <Button type="button" variant="secondary" onClick={() => setTurningOff(false)}>Cancel</Button>
              </div>
            </form>
          ) : (
            <Button type="button" variant="secondary" onClick={() => { setTurningOff(true); setMsg(null); }}>Turn off two-step sign-in</Button>
          )}
        </>
      ) : setup ? (
        <form onSubmit={confirm} className="space-y-2.5" noValidate>
          <p className="text-sm text-ink-600">1. In your authenticator app (Google Authenticator, Microsoft Authenticator or similar), add an account by scanning this code.</p>
          <QrCode value={setup.uri} label="QR code to add RESTORA to your authenticator app" className="h-44 w-44 rounded-md border border-ink-200 bg-white p-1" />
          <p className="text-xs text-ink-500">Cannot scan? Type this key in the app instead: <span className="break-all font-mono">{setup.secret.replace(/(.{4})/g, "$1 ").trim()}</span></p>
          <label htmlFor="tf-code" className="block text-sm text-ink-600">2. Type the 6-digit code the app now shows for RESTORA.</label>
          <input id="tf-code" name="tf-code" inputMode="numeric" autoComplete="one-time-code" maxLength={7} className={inputClass} />
          <div className="flex gap-2">
            <Button type="submit" variant="primary" loading={busy}>Turn on</Button>
            <Button type="button" variant="secondary" onClick={() => setSetup(null)}>Cancel</Button>
          </div>
        </form>
      ) : (
        <>
          <p className="text-sm text-ink-600">Off. With it on, someone who learns your password still cannot sign in without your phone. Recommended for owners and managers.</p>
          <Button type="button" variant="primary" loading={busy} onClick={begin}>Turn on two-step sign-in</Button>
          <p className="text-xs text-ink-500">You will be asked for your password first. Signing in with Google is not affected.</p>
        </>
      )}
    </section>
  );
}

export function SecurityPanel() {
  const [status, setStatus] = useState<Status | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [emailMsg, setEmailMsg] = useState<{ tone: "error" | "success" | "info"; text: string } | null>(null);
  const [codesError, setCodesError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"email" | "codes" | null>(null);
  const [generated, setGenerated] = useState<Generated | null>(null);
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    try {
      setStatus(await api<Status>("/api/auth/security"));
      setLoadError(null);
    } catch (err) {
      setLoadError(describeError(err));
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  // Leaving the page while unsaved codes are on screen loses them for good.
  useEffect(() => {
    if (!generated || saved) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [generated, saved]);

  async function sendVerification() {
    setBusy("email");
    setEmailMsg(null);
    try {
      const res = await api<{ status: "sent" | "already_verified"; email: string }>("/api/auth/email/verify-request", { method: "POST", body: {} });
      setEmailMsg(res.status === "sent"
        ? { tone: "success", text: `A confirmation link was sent to ${res.email}. It works once and expires in 24 hours.` }
        : { tone: "info", text: "This address is already confirmed." });
      if (res.status === "already_verified") void load();
    } catch (err) {
      setEmailMsg({ tone: "error", text: describeError(err) });
    } finally {
      setBusy(null);
    }
  }

  async function generate() {
    if (status?.recovery.total && !window.confirm("Generate a new set? Every recovery code you have now will stop working.")) return;
    setBusy("codes");
    setCodesError(null);
    try {
      const g = await api<Generated>("/api/auth/recovery-codes", { method: "POST", body: {} });
      setGenerated(g);
      setSaved(false);
      setCopied(false);
    } catch (err) {
      setCodesError(describeError(err));
    } finally {
      setBusy(null);
    }
  }

  function download() {
    if (!generated || !status) return;
    const url = URL.createObjectURL(new Blob([codesText(status.email, generated)], { type: "text/plain;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `restora-recovery-codes-${generated.generatedAt.slice(0, 10)}.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }

  async function copy() {
    if (!generated || !status) return;
    try {
      await navigator.clipboard.writeText(codesText(status.email, generated));
      setCopied(true);
    } catch {
      setCodesError("Copying is blocked in this browser. Download or print the codes instead.");
    }
  }

  function finish() {
    setGenerated(null);
    setSaved(false);
    // Show "Loading…" until the new set is counted, not the stale "You have no recovery codes".
    setStatus(null);
    void load();
  }

  if (loadError) return <FormAlert>{loadError}</FormAlert>;
  if (!status) return <p className="text-sm text-ink-500">Loading…</p>;
  const { recovery, emailDelivery } = status;
  const pin = status.pin ?? { set: false, updatedAt: null, locked: false, disabled: false };

  if (generated) {
    return (
      <div className="space-y-4">
        {/* Only the code sheet is printed. */}
        <style>{`@media print { body * { visibility: hidden !important; } #recovery-sheet, #recovery-sheet * { visibility: visible !important; } #recovery-sheet { position: absolute; inset: 0 auto auto 0; width: 100%; padding: 24px; } }`}</style>
        <FormAlert tone="info">Save these codes now. They are shown only once and cannot be displayed again.</FormAlert>
        <div id="recovery-sheet" className="rounded-lg border border-ink-200 bg-ink-50 p-4">
          <p className="text-sm font-semibold text-ink-900">RESTORA owner recovery codes</p>
          <p className="mt-0.5 text-xs text-ink-500">{status.email} · generated {fmt(generated.generatedAt)}</p>
          <ol className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1.5 font-mono text-[13px] text-ink-900" aria-label="Recovery codes">
            {generated.codes.map((c) => <li key={c} className="whitespace-nowrap">{c}</li>)}
          </ol>
          <p className="mt-3 text-xs text-ink-500">Each code works once at /recover. Keep this offline; never email or message it.</p>
        </div>
        <div className="grid grid-cols-3 gap-2">
          <Button type="button" variant="secondary" onClick={download}>Download</Button>
          <Button type="button" variant="secondary" onClick={() => window.print()}>Print</Button>
          <Button type="button" variant="secondary" onClick={copy}>{copied ? "Copied" : "Copy"}</Button>
        </div>
        {codesError && <FormAlert>{codesError}</FormAlert>}
        {generated.notice !== "sent" && (
          <p className="text-xs text-ink-500">{generated.notice === "not_verified" ? "No notice email was sent because your address is not confirmed." : "No notice email was sent because email delivery is not configured."}</p>
        )}
        <label className="flex items-start gap-2 text-sm text-ink-700">
          <input type="checkbox" className="mt-0.5 h-4 w-4" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
          I have saved these codes somewhere safe
        </label>
        <Button type="button" variant="primary" size="lg" className="w-full" disabled={!saved} onClick={finish}>Done</Button>
      </div>
    );
  }

  return (
    <div className="space-y-7">
      <section aria-labelledby="sec-email" className="space-y-2.5">
        <h2 id="sec-email" className="text-sm font-semibold text-ink-900">Email address</h2>
        {status.emailVerifiedAt ? (
          <p className="text-sm text-ink-600">Confirmed {fmt(status.emailVerifiedAt)}. Reset links and security notices go to {status.email}.</p>
        ) : (
          <>
            <p className="text-sm text-ink-600">Not confirmed. Until it is, no reset link or security notice is emailed to {status.email}.</p>
            {emailDelivery.configured ? (
              <Button type="button" variant="secondary" loading={busy === "email"} onClick={sendVerification}>Send confirmation email</Button>
            ) : (
              <FormAlert tone="error">
                Email delivery is not set up, so a confirmation email cannot be sent. Connect an e-mail provider under Integrations › Messaging (or, on a hosted server, turn on the host&apos;s email relay or set RESEND_API_KEY, RESEND_FROM and PUBLIC_BASE_URL). {emailDelivery.problems.join(". ")}
              </FormAlert>
            )}
          </>
        )}
        {emailMsg && <FormAlert tone={emailMsg.tone}>{emailMsg.text}</FormAlert>}
      </section>

      <section aria-labelledby="sec-pin" className="space-y-2.5">
        <h2 id="sec-pin" className="text-sm font-semibold text-ink-900">Till PIN</h2>
        {status.authMethod === "PIN" ? (
          <p className="text-sm text-ink-600">You are signed in with your PIN at a shared till. To set or change the PIN, sign in with your password first.</p>
        ) : (
          <>
            <p className="text-sm text-ink-600">
              {pin.disabled
                ? "Your PIN was disabled after too many wrong tries. Set a new one here, or ask a manager to reset it."
                : pin.set
                  ? `PIN set${pin.updatedAt ? ` ${fmt(pin.updatedAt)}` : ""}.${pin.locked ? " Locked for a few minutes after wrong tries." : ""} On a till the owner has enrolled, you pick your name and enter it to take over.`
                  : "No PIN yet. With one, you take over an enrolled till by picking your name and entering it, instead of typing your password in front of guests."}
            </p>
            <PinForm hasPin={pin.set && !pin.disabled} onSaved={load} />
          </>
        )}
      </section>

      {status.authMethod !== "PIN" && <TwoFactorSection email={status.email} />}

      <section aria-labelledby="sec-codes" className="space-y-2.5">
        <h2 id="sec-codes" className="text-sm font-semibold text-ink-900">Recovery codes</h2>
        {recovery.eligible ? (
          <>
            <p className="text-sm text-ink-600">
              {recovery.total === 0
                ? "You have no recovery codes. They let you set a new password without email, including on an offline desktop."
                : `${recovery.remaining} of ${recovery.total} codes unused · generated ${fmt(recovery.generatedAt!)}.`}
            </p>
            {recovery.total > 0 && recovery.remaining <= 2 && <FormAlert tone="error">You are running out of recovery codes. Generate a new set.</FormAlert>}
            <Button type="button" variant={recovery.total === 0 ? "primary" : "secondary"} loading={busy === "codes"} onClick={generate}>
              {recovery.total === 0 ? "Generate recovery codes" : "Generate a new set"}
            </Button>
            <p className="text-xs text-ink-500">You will be asked for your password first.</p>
            {codesError && <FormAlert>{codesError}</FormAlert>}
          </>
        ) : (
          <p className="text-sm text-ink-600">Recovery codes are for organization owners. If you lose your password, the owner or an administrator can issue you a one-time password link from Team.</p>
        )}
      </section>

      {recovery.eligible && (
        <section aria-labelledby="sec-owners" className="space-y-2.5">
          <h2 id="sec-owners" className="text-sm font-semibold text-ink-900">Business continuity</h2>
          {recovery.activeOwners < 2 ? (
            <FormAlert tone="info">
              You are the only active owner. Add a second trusted owner so the business is never locked out if one owner loses access.{" "}
              <Link href="/staff" className="font-medium underline">Open Staff</Link>
            </FormAlert>
          ) : (
            <p className="text-sm text-ink-600">{recovery.activeOwners} active owners. Another owner can issue you a password link if you are locked out.</p>
          )}
        </section>
      )}
    </div>
  );
}
