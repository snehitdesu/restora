"use client";

import { useEffect, useState } from "react";

/**
 * Connection banner for the counter (UX fix list 2026-11-25). What it says depends on where RESTORA runs, because the
 * consequences differ:
 *  - desktop: the app and its database are on this PC, so billing carries on without the internet; only cloud sync
 *    and online features wait.
 *  - hosted: the restaurant lives on the server, so nothing new can be saved until the connection is back.
 * Shown only while the browser reports that it is offline; hidden again as soon as it is back.
 */
export function ConnectionBanner({ desktop }: { desktop: boolean }) {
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
  if (online) return null;
  return (
    <div role="status" aria-live="polite" className={`px-4 py-2 text-sm font-semibold ${desktop ? "bg-warn-50 text-warn-700" : "bg-bad-500 text-white"}`}>
      {desktop
        ? "No internet. Billing and printing keep working on this PC; cloud sync and online orders will catch up when it is back."
        : "No internet. New orders and payments cannot be saved until the connection is back. Keep the order on screen and try again."}
    </div>
  );
}
