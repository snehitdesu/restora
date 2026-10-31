"use client";

/**
 * "Lock" in the POS bar: ends this session and shows the PIN lock screen, so the next cashier takes over with
 * their PIN (docs/staff-pin-login.md). Only rendered once the server confirms this browser is an enrolled
 * terminal; on any other browser the bar shows just "Sign out".
 */
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api/client";
import { BACKGROUND_HEADER } from "@/constants/auth";
import { Icon } from "@/components/ui/Icon";

export function LockTerminalButton() {
  const router = useRouter();
  const [terminal, setTerminal] = useState<{ id: string; name: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    api<{ terminal: { id: string; name: string } | null }>("/api/auth/pin/terminal", { headers: { [BACKGROUND_HEADER]: "1" } })
      .then((r) => { if (alive) setTerminal(r.terminal); })
      .catch(() => { /* not a terminal, or offline: no Lock button */ });
    return () => { alive = false; };
  }, []);

  if (!terminal) return null;
  return (
    <button
      type="button"
      disabled={busy}
      title={`Lock this till (${terminal.name}) so the next person signs in with their PIN`}
      onClick={async () => {
        setBusy(true);
        try {
          await api("/api/auth/pin/lock", { method: "POST", body: {} });
        } catch {
          /* the session is revoked server-side where possible; show the lock screen regardless */
        }
        router.replace("/lock?next=%2Fpos");
        router.refresh();
      }}
      className="inline-flex h-9 items-center gap-1.5 rounded-md px-2.5 text-sm text-white/80 hover:bg-white/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500"
    >
      <Icon name="shield" /> <span className="sr-only sm:not-sr-only">{busy ? "Locking…" : "Lock"}</span>
    </button>
  );
}
