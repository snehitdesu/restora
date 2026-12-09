"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";

/** The desktop preload's update calls (desktop/preload/app.ts). Absent in a browser and in cloud mode. */
export type DesktopUpdateBridge = {
  updateStatus: () => Promise<{ current: string; available: { version: string; testBuild: boolean } | null }>;
  installUpdate: () => Promise<{ started: boolean; reason?: string }>;
  onUpdateAvailable: (handler: (u: { version: string }) => void) => () => void;
};

const bridge = (): Partial<DesktopUpdateBridge> | undefined => (typeof window === "undefined" ? undefined : (window as unknown as { aharosDesktop?: Partial<DesktopUpdateBridge> }).aharosDesktop);

/**
 * "A new RESTORA is available" on the desktop app, for the people who look after the restaurant. Installing is the
 * Owner's choice: the desktop asks for confirmation and checks the Owner is signed in before anything happens.
 */
export function DesktopUpdateBanner({ visible }: { visible: boolean }) {
  const [version, setVersion] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    const b = bridge();
    if (!visible || typeof b?.updateStatus !== "function") return;
    let live = true;
    b.updateStatus()
      .then((s) => live && setVersion(s.available?.version ?? null))
      .catch(() => undefined);
    const off = typeof b.onUpdateAvailable === "function" ? b.onUpdateAvailable((u) => live && setVersion(u.version)) : () => undefined;
    return () => {
      live = false;
      off();
    };
  }, [visible]);

  if (!visible || !version) return null;

  const install = async () => {
    const b = bridge();
    if (typeof b?.installUpdate !== "function") return;
    setBusy(true);
    setNote(null);
    try {
      const r = await b.installUpdate();
      if (!r.started && r.reason && r.reason !== "Cancelled") setNote(r.reason);
    } catch {
      setNote("The update could not be started. Try again from the RESTORA menu.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div role="status" className="mb-4 flex flex-wrap items-center gap-3 rounded-lg border border-brand-200 bg-brand-50 px-3 py-2 text-sm text-ink-900">
      <p className="min-w-0 flex-1 font-medium">
        RESTORA {version} is available. The Owner can install it when the restaurant is quiet; RESTORA closes for about two minutes.
        {note && <span className="mt-1 block font-normal text-ink-600">{note}</span>}
      </p>
      <Button variant="primary" size="sm" onClick={install} loading={busy}>
        Install update
      </Button>
    </div>
  );
}
