"use client";

/**
 * Locks an enrolled counter's POS after the Owner's auto-lock time with no input (Settings -> Organization,
 * "Lock counters after"), through the same path as the Lock button: the session is ended on the server and the PIN
 * screen is shown. Renders nothing. Inactive on a browser that is not an enrolled counter, or when the Owner chose
 * "Never". Paused while a bill is being entered or paid (features/pos/autoLock.ts).
 */
import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api/client";
import { BACKGROUND_HEADER } from "@/constants/auth";
import { AUTO_LOCK_CHECK_MS, autoLockDue } from "@/features/pos/autoLock";

const INPUT_EVENTS = ["pointerdown", "keydown", "wheel", "touchstart"] as const;

export function CounterAutoLock({ busy, lockPath = "/lock?next=%2Fpos" }: { busy: boolean; lockPath?: string }) {
  const [minutes, setMinutes] = useState<number | null>(null);
  const lastInput = useRef(Date.now());
  const busyRef = useRef(busy);
  const locking = useRef(false);

  // The counter's auto-lock time; null on a browser that is not an enrolled counter.
  useEffect(() => {
    let alive = true;
    api<{ terminal: { autoLockMinutes?: number | null } | null }>("/api/auth/pin/terminal", { headers: { [BACKGROUND_HEADER]: "1" } })
      .then((r) => { if (alive) setMinutes(r.terminal?.autoLockMinutes ?? null); })
      .catch(() => { /* not a counter, or offline: no auto-lock */ });
    return () => { alive = false; };
  }, []);

  // A finished bill restarts the idle count.
  useEffect(() => {
    if (busyRef.current && !busy) lastInput.current = Date.now();
    busyRef.current = busy;
  }, [busy]);

  useEffect(() => {
    if (minutes === null) return;
    const touch = () => { lastInput.current = Date.now(); };
    for (const e of INPUT_EVENTS) window.addEventListener(e, touch, { passive: true });
    const timer = window.setInterval(() => {
      if (locking.current || !autoLockDue({ minutes, lastInputAt: lastInput.current, busy: busyRef.current }, Date.now())) return;
      locking.current = true;
      api("/api/auth/pin/lock", { method: "POST", body: {} })
        .catch(() => { /* ended server-side where possible; show the lock screen regardless, as the Lock button does */ })
        .finally(() => window.location.replace(lockPath));
    }, AUTO_LOCK_CHECK_MS);
    return () => {
      for (const e of INPUT_EVENTS) window.removeEventListener(e, touch);
      window.clearInterval(timer);
    };
  }, [minutes, lockPath]);

  return null;
}
