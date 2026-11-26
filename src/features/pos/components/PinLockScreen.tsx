"use client";

/**
 * Shared-device lock screen (docs/staff-pin-login.md). Shown on a browser the owner enrolled as a terminal
 * (`aharos_terminal` cookie). Lists this outlet's staff who have a PIN, by name and role (never e-mail), and lets
 * one of them open a PIN session with a keypad. The server decides everything: who is listed, whether the PIN is
 * right, lockouts. The PIN lives in component state only until the request is sent and is wiped after every attempt.
 *
 * A browser that is not a terminal is told so and sent to the password sign-in: a PIN alone never signs anyone in
 * anywhere else.
 */
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api, ApiError, describeError } from "@/lib/api/client";
import { PIN_MAX_LENGTH, PIN_MIN_LENGTH, safeReturnPath } from "@/constants/auth";
import { humanize } from "@/lib/format";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";

export type PinProfile = { id: string; name: string; roles: string[]; locked: boolean };
export type TerminalInfo = { id: string; name: string; outletId: string };

/** The on-screen keypad used by the lock screen and by in-place approvals (DiscountDialog). */
export function PinPad({ value, onChange, onSubmit, disabled, label = "PIN", busy }: { value: string; onChange: (pin: string) => void; onSubmit: () => void; disabled?: boolean; label?: string; busy?: boolean }) {
  const press = (d: string) => { if (!disabled && value.length < PIN_MAX_LENGTH) onChange(value + d); };
  const back = () => !disabled && onChange(value.slice(0, -1));
  const keyCls = "h-14 rounded-lg border border-ink-200 bg-paper text-xl font-semibold text-ink-900 hover:bg-ink-50 active:bg-ink-100 disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500";
  return (
    <div className="space-y-3" data-testid="pin-pad">
      <label className="block text-sm font-medium text-ink-700">
        {label}
        <input
          type="password"
          inputMode="numeric"
          autoComplete="one-time-code"
          aria-label={label}
          value={value}
          disabled={disabled}
          maxLength={PIN_MAX_LENGTH}
          onChange={(e) => onChange(e.target.value.replace(/\D/g, "").slice(0, PIN_MAX_LENGTH))}
          onKeyDown={(e) => { if (e.key === "Enter" && value.length >= PIN_MIN_LENGTH) { e.preventDefault(); onSubmit(); } }}
          className="mt-1 h-12 w-full rounded-lg border border-ink-300 bg-paper px-3 text-center font-mono text-2xl tracking-[0.5em] text-ink-900 focus:border-brand-500 focus:outline-none focus:ring-[3px] focus:ring-brand-500/20"
          data-autofocus
        />
      </label>
      <div className="grid grid-cols-3 gap-2" role="group" aria-label="Keypad">
        {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((d) => <button key={d} type="button" className={keyCls} disabled={disabled} onClick={() => press(d)}>{d}</button>)}
        <button type="button" className={`${keyCls} text-base`} disabled={disabled || !value} onClick={() => onChange("")} aria-label="Clear">Clear</button>
        <button type="button" className={keyCls} disabled={disabled} onClick={() => press("0")}>0</button>
        <button type="button" className={`${keyCls} text-base`} disabled={disabled || !value} onClick={back} aria-label="Backspace">⌫</button>
      </div>
      <Button type="button" variant="primary" size="lg" className="w-full" onClick={onSubmit} loading={busy} disabled={disabled || value.length < PIN_MIN_LENGTH}>Unlock</Button>
    </div>
  );
}

export function PinLockScreen({ next }: { next?: string }) {
  const router = useRouter();
  const [terminal, setTerminal] = useState<TerminalInfo | null | undefined>(undefined);
  const [profiles, setProfiles] = useState<PinProfile[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [who, setWho] = useState<PinProfile | null>(null);
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  /** Counts refusals: each one replays the shake (UX fix list 2026-11-25). */
  const [refusals, setRefusals] = useState(0);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const t = await api<{ terminal: TerminalInfo | null }>("/api/auth/pin/terminal");
      setTerminal(t.terminal);
      if (!t.terminal) return;
      const p = await api<{ profiles: PinProfile[] }>("/api/auth/pin/profiles");
      setProfiles(p.profiles);
    } catch (e) {
      setTerminal(null);
      setLoadError(describeError(e));
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const unlock = async () => {
    if (!who || busy || pin.length < PIN_MIN_LENGTH) return;
    const secret = pin;
    setPin(""); // nothing lingers in the field whatever the outcome
    setBusy(true);
    setError(null);
    try {
      await api("/api/auth/pin/switch", { method: "POST", body: { userId: who.id, pin: secret } });
      router.replace(safeReturnPath(next ?? "/pos"));
      router.refresh();
    } catch (e) {
      setBusy(false);
      if (e instanceof ApiError && e.status === 429) setError(`Too many attempts at this terminal. Try again in ${e.retryAfterSeconds ?? 60}s.`);
      else if (e instanceof ApiError && e.status === 401) { setError(e.message || "PIN incorrect"); setRefusals((n) => n + 1); }
      else setError(describeError(e));
      void load(); // a lock may have just been applied: refresh who is shown as locked
    }
  };

  if (terminal === undefined) return <p className="text-sm text-ink-500">Loading…</p>;
  if (terminal === null) {
    return (
      <div className="space-y-4">
        <p role="alert" className="rounded-lg border border-info-100 bg-info-50 px-3.5 py-2.5 text-sm text-info-700">
          {loadError ?? "This device is not set up as a till. A PIN only works on a device the owner or manager has enrolled under Settings → Terminals."}
        </p>
        <a href={`/login?password=1${next ? `&next=${encodeURIComponent(next)}` : ""}`} className="inline-flex h-12 w-full items-center justify-center rounded-lg bg-action-brand px-3 text-[15px] font-medium text-white hover:bg-action-brand-hover">Sign in with your password</a>
      </div>
    );
  }

  if (!who) {
    return (
      <div className="space-y-4">
        <p className="text-sm text-ink-600">Terminal <span className="font-medium text-ink-900">{terminal.name}</span>. Who is taking over?</p>
        {profiles.length === 0 ? (
          <p className="rounded-lg border border-ink-200 bg-ink-50 px-3.5 py-2.5 text-sm text-ink-600">Nobody at this outlet has a till PIN yet. Each person sets theirs under Account → Security after signing in with their password.</p>
        ) : (
          <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2" aria-label="Staff">
            {profiles.map((p) => (
              <li key={p.id}>
                <button type="button" onClick={() => { setWho(p); setError(null); }} className="flex w-full items-center gap-3 rounded-lg border border-ink-200 bg-paper px-3 py-2.5 text-left hover:border-brand-400 hover:bg-brand-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-ink-100 text-ink-600"><Icon name="user" /></span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-ink-900">{p.name}</span>
                    <span className="block truncate text-xs text-ink-500">{p.roles.map(humanize).join(", ")}{p.locked && " · locked"}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <a href={`/login?password=1${next ? `&next=${encodeURIComponent(next)}` : ""}`} className="block text-center text-[13.5px] font-medium text-brand-700 hover:underline">Sign in with a password instead</a>
      </div>
    );
  }

  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void unlock(); }} noValidate>
      <div className="flex items-center justify-between">
        <p className="text-sm text-ink-600">Unlocking as <span className="font-medium text-ink-900">{who.name}</span></p>
        <button type="button" className="text-[13.5px] font-medium text-brand-700 hover:underline" onClick={() => { setWho(null); setPin(""); setError(null); }}>Not you?</button>
      </div>
      {who.locked && <p className="rounded-lg border border-warn-100 bg-warn-50 px-3.5 py-2.5 text-sm text-warn-700">This PIN is locked after too many wrong tries. Wait 15 minutes, or ask a manager to reset it.</p>}
      <div key={refusals} className={refusals ? "animate-shake" : undefined}>
        <PinPad value={pin} onChange={setPin} onSubmit={() => void unlock()} busy={busy} />
      </div>
      {error && (
        <p role="alert" className="flex items-start gap-2 rounded-lg border border-bad-100 bg-bad-50 px-3.5 py-2.5 text-sm text-bad-700">
          <Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </p>
      )}
    </form>
  );
}
