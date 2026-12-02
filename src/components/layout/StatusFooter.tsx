"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

/**
 * The trust footer (UX fix list 2026-11-25): at a glance, is RESTORA connected, where does it run, and where are the
 * backups and the cloud link. Facts only: nothing here claims a sync or a backup it has not checked; those pages say.
 */
export function StatusFooter({ desktop, cloudSync, canSeeDevices }: { desktop: boolean; cloudSync: boolean; canSeeDevices: boolean }) {
  const [online, setOnline] = useState(true);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);
  return (
    <footer className="print:hidden flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-ink-200 px-4 py-2 text-xs text-ink-600 lg:px-6" aria-label="Status">
      <span className="inline-flex items-center gap-1.5" role="status" aria-live="polite">
        <span aria-hidden className={`h-2 w-2 rounded-full ${online ? "bg-ok-500" : desktop ? "bg-warn-500" : "bg-bad-500"}`} />
        {online ? "Connected" : desktop ? "No internet: billing works on this PC" : "No internet"}
      </span>
      <span>{desktop ? "RESTORA Desktop, data on this PC" : "RESTORA online"}</span>
      {desktop && canSeeDevices && <Link href="/settings/backups" className="underline underline-offset-2 hover:text-ink-900">Backups</Link>}
      {desktop && cloudSync && canSeeDevices && <Link href="/settings/cloud-sync" className="underline underline-offset-2 hover:text-ink-900">Cloud sync</Link>}
    </footer>
  );
}

/** Online / offline in the top bar (UI pass 7): a dot and a word, next to the outlet, so nobody bills unaware. */
export function ConnectionPill({ desktop }: { desktop: boolean }) {
  const [online, setOnline] = useState(true);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => { window.removeEventListener("online", update); window.removeEventListener("offline", update); };
  }, []);
  return (
    <span role="status" aria-live="polite" title={online ? "Connected" : desktop ? "No internet: billing works on this PC" : "No internet"}
      className={`hidden shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium sm:inline-flex ${online ? "border-ok-200 text-ok-700" : desktop ? "border-warn-300 bg-warn-50 text-warn-800" : "border-bad-300 bg-bad-50 text-bad-700"}`}>
      <span aria-hidden className={`h-2 w-2 rounded-full ${online ? "bg-ok-500" : desktop ? "bg-warn-500" : "bg-bad-500"}`} />
      {online ? "Online" : "Offline"}
    </span>
  );
}
