"use client";

/**
 * Settings -> Organization, "Sign-in and counter lock" (the Owner only): how long an unused screen stays signed in,
 * and whether enrolled counters lock themselves (PIN to resume). Server: services/signInTimingSettings.ts. Saving asks
 * for the Owner's password (step-up) through the api client.
 */
import { useEffect, useState } from "react";
import { api, describeError } from "@/lib/api/client";
import { useQuery } from "@/lib/hooks/useApi";
import { Button } from "@/components/ui/Button";
import { Field, Select } from "@/components/ui/Form";
import { Card } from "@/components/ui/Page";
import { ErrorState, LoadingState } from "@/components/ui/States";
import { useToast } from "@/components/ui/Toast";

export type SignInTimingView = {
  sessionIdleMinutes: number | null;
  autoLockMinutes: number | null;
  effectiveIdleMinutes: number;
  deploymentDefaultIdleMinutes: number;
  ceilingIdleMinutes: number;
  choices: { sessionIdleMinutes: number[]; autoLockMinutes: number[] };
};

export const SIGN_IN_TIMING_PATH = "/api/master/organization/sign-in-timing";

/** "15 minutes", "1 hour", "12 hours". */
export function durationLabel(minutes: number): string {
  if (minutes % 60 === 0) {
    const h = minutes / 60;
    return `${h} hour${h === 1 ? "" : "s"}`;
  }
  return `${minutes} minute${minutes === 1 ? "" : "s"}`;
}

const DEFAULT = "default";
const NEVER = "never";

export function SignInTimingCard() {
  const q = useQuery<SignInTimingView>(SIGN_IN_TIMING_PATH);
  const toast = useToast();
  const [idle, setIdle] = useState(DEFAULT);
  const [lock, setLock] = useState(NEVER);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!q.data) return;
    setIdle(q.data.sessionIdleMinutes === null ? DEFAULT : String(q.data.sessionIdleMinutes));
    setLock(q.data.autoLockMinutes === null ? NEVER : String(q.data.autoLockMinutes));
  }, [q.data]);

  if (q.error) return <Card title="Sign-in and counter lock"><ErrorState error={q.error} onRetry={q.reload} compact /></Card>;
  if (!q.data) return <Card title="Sign-in and counter lock"><LoadingState /></Card>;
  const v = q.data;
  const capped = (m: number) => m > v.ceilingIdleMinutes;
  const changed = idle !== (v.sessionIdleMinutes === null ? DEFAULT : String(v.sessionIdleMinutes)) || lock !== (v.autoLockMinutes === null ? NEVER : String(v.autoLockMinutes));

  const save = async () => {
    setBusy(true);
    try {
      const body = { sessionIdleMinutes: idle === DEFAULT ? null : Number(idle), autoLockMinutes: lock === NEVER ? null : Number(lock) };
      const next = await api<SignInTimingView>(SIGN_IN_TIMING_PATH, { method: "PATCH", body });
      q.setData(() => next);
      toast.show("Sign-in settings saved", "ok");
    } catch (e) {
      toast.show(describeError(e), "bad");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title="Sign-in and counter lock" className="mt-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Sign out after no use for" name="sessionIdleMinutes" hint={`Now: ${durationLabel(v.effectiveIdleMinutes)}. Enrolled counters come back with a staff PIN; other devices with the password.`}>
          <Select value={idle} onChange={(e) => setIdle(e.target.value)} disabled={busy}>
            <option value={DEFAULT}>Standard ({durationLabel(v.deploymentDefaultIdleMinutes)})</option>
            {v.choices.sessionIdleMinutes.map((m) => (
              <option key={m} value={String(m)}>{durationLabel(m)}{capped(m) ? ` (limited to ${durationLabel(v.ceilingIdleMinutes)} here)` : ""}</option>
            ))}
          </Select>
        </Field>
        <Field label="Lock counters after no use for" name="autoLockMinutes" hint="Only on the POS of counters enrolled under Terminals, and never while a bill is being entered or paid. Sent and held orders are kept; the next person unlocks with their PIN.">
          <Select value={lock} onChange={(e) => setLock(e.target.value)} disabled={busy}>
            <option value={NEVER}>Never (lock by hand)</option>
            {v.choices.autoLockMinutes.map((m) => <option key={m} value={String(m)}>{durationLabel(m)}</option>)}
          </Select>
        </Field>
      </div>
      <p className="mt-3 text-xs text-ink-500">Refunds, voids and settings changes still ask for a password, whatever you choose here. Saving asks for your password.</p>
      <div className="mt-3 flex justify-end">
        <Button onClick={save} disabled={!changed || busy}>{busy ? "Saving…" : "Save"}</Button>
      </div>
    </Card>
  );
}
