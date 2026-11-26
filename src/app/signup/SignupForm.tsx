"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { api, ApiError, describeError } from "@/lib/api/client";
import { Button } from "@/components/ui/Button";
import { FormAlert, inputClass, useHydrated } from "@/components/auth/PasswordFields";

type Field = "organizationName" | "outletName" | "ownerName" | "email";
type Values = Record<Field, string>;

const FIELDS: Array<{ name: Field; label: string; hint?: string; type?: string; autoComplete: string; maxLength: number }> = [
  { name: "organizationName", label: "Restaurant or organization name", hint: "The name your team and guests know you by.", autoComplete: "organization", maxLength: 120 },
  { name: "outletName", label: "First outlet name", hint: "Your first location, for example “Main branch”. You can add more later.", autoComplete: "off", maxLength: 120 },
  { name: "ownerName", label: "Your name", autoComplete: "name", maxLength: 120 },
  { name: "email", label: "Your email", hint: "You will sign in with this address. We send a link to confirm it.", type: "email", autoComplete: "email", maxLength: 200 },
];

const EMPTY: Values = {
  organizationName: "Enter the restaurant or organization name",
  outletName: "Enter the first outlet name",
  ownerName: "Enter your name",
  email: "Enter your email address",
};

/** What went wrong, in words for a restaurant owner; field problems go next to their field. */
export function explainSignupError(err: unknown): { message: string; fields: Partial<Values> } {
  if (err instanceof ApiError) {
    if (err.status === 422) {
      const fe = (err.details as { fieldErrors?: Partial<Record<Field, string[]>> } | undefined)?.fieldErrors ?? {};
      const fields: Partial<Values> = {};
      for (const f of FIELDS) if (fe[f.name]?.length) fields[f.name] = fe[f.name]![0];
      return { message: Object.keys(fields).length ? "Check the highlighted fields." : err.message, fields };
    }
    if (err.status === 429) return { message: `Too many attempts. Please wait ${Math.max(1, Math.ceil((err.retryAfterSeconds ?? 60) / 60))} minute(s) and try again.`, fields: {} };
    if (err.status === 403 || err.status === 503) return { message: err.message, fields: {} };
  }
  return { message: describeError(err), fields: {} };
}

export function SignupForm() {
  const hydrated = useHydrated();
  const formRef = useRef<HTMLFormElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Partial<Values>>({});
  const [sent, setSent] = useState<{ values: Values; message: string } | null>(null);
  const [resent, setResent] = useState(false);

  const focusField = (name: Field) => formRef.current?.querySelector<HTMLInputElement>(`#signup-${name}`)?.focus();

  async function send(values: Values): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ message: string }>("/api/auth/signup/request", { method: "POST", body: values });
      setSent({ values, message: res.message });
      return true;
    } catch (err) {
      const { message, fields } = explainSignupError(err);
      setError(message);
      setFieldErrors(fields);
      const first = FIELDS.find((f) => fields[f.name]);
      if (first) focusField(first.name);
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const data = new FormData(e.currentTarget);
    const values = Object.fromEntries(FIELDS.map((f) => [f.name, String(data.get(f.name) ?? "").trim()])) as Values;
    const missing: Partial<Values> = {};
    for (const f of FIELDS) if (!values[f.name]) missing[f.name] = EMPTY[f.name];
    if (Object.keys(missing).length) {
      setFieldErrors(missing);
      setError("Fill in every field.");
      focusField(FIELDS.find((f) => missing[f.name])!.name);
      return;
    }
    setFieldErrors({});
    await send(values);
  }

  if (sent) {
    return (
      <div className="space-y-4" aria-live="polite">
        <FormAlert tone="success">{sent.message}</FormAlert>
        <p className="text-sm text-ink-600">
          We sent it to <strong className="font-semibold text-ink-900">{sent.values.email}</strong>. Open the link on any device to confirm the address and
          choose your password. If nothing arrives in a few minutes, check your spam folder.
        </p>
        {resent && <FormAlert tone="info">A new link is on its way. Only the newest link works.</FormAlert>}
        {error && <FormAlert>{error}</FormAlert>}
        <Button
          type="button" variant="secondary" size="lg" className="w-full" loading={busy}
          onClick={async () => {
            setResent(false);
            if (await send(sent.values)) setResent(true);
          }}
        >
          Send the link again
        </Button>
        <button
          type="button" className="block w-full rounded text-center text-sm font-medium text-brand-700 hover:underline"
          onClick={() => {
            setSent(null);
            setResent(false);
            setError(null);
          }}
        >
          Use a different email address
        </button>
      </div>
    );
  }

  return (
    <form ref={formRef} method="post" onSubmit={submit} className="space-y-4" noValidate>
      {FIELDS.map((f) => {
        const problem = fieldErrors[f.name];
        const describedBy = [f.hint ? `signup-${f.name}-hint` : null, problem ? `signup-${f.name}-error` : null].filter(Boolean).join(" ") || undefined;
        return (
          <div key={f.name}>
            <label htmlFor={`signup-${f.name}`} className="block text-sm font-medium text-ink-700">{f.label}</label>
            <input
              id={`signup-${f.name}`} name={f.name} type={f.type ?? "text"} autoComplete={f.autoComplete} maxLength={f.maxLength} required
              aria-invalid={problem ? true : undefined} aria-describedby={describedBy}
              className={`${inputClass} ${problem ? "border-bad-500" : ""}`}
            />
            {f.hint && <p id={`signup-${f.name}-hint`} className="mt-1 text-xs text-ink-500">{f.hint}</p>}
            {problem && <p id={`signup-${f.name}-error`} className="mt-1 text-sm text-bad-700">{problem}</p>}
          </div>
        );
      })}
      {error && <FormAlert>{error}</FormAlert>}
      <Button type="submit" variant="primary" size="lg" className="w-full" loading={busy} disabled={!hydrated}>
        Send confirmation link
      </Button>
      <p className="text-xs text-ink-500">Nothing is created until you open the link and choose a password. The link works once and expires in 24 hours.</p>
      <Link href="/login" className="block text-center text-sm font-medium text-brand-700 hover:underline">Back to sign in</Link>
    </form>
  );
}
