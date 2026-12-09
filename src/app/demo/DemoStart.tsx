"use client";

import { useState } from "react";
import { api } from "@/lib/api/client";
import { Button } from "@/components/ui/Button";

export function DemoStart() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      await api("/api/auth/demo", { method: "POST", body: {} });
      window.location.assign("/dashboard");
    } catch (e) {
      setError(e instanceof Error ? e.message : "The demo could not be opened. Please try again.");
      setBusy(false);
    }
  };
  return (
    <div className="space-y-4 text-sm text-ink-700">
      <ul className="list-disc space-y-1 pl-5">
        <li>You are the owner of a sample café with a menu, recipes, stock and tables.</li>
        <li>Everyone trying the demo shares the same café, and it is rebuilt every night.</li>
        <li>Nothing leaves the demo: no e-mail or message is sent, and no payment is real.</li>
        <li>Your demo visit lasts 2 hours. Please do not type real guest details.</li>
      </ul>
      {error && <p role="alert" className="text-bad-700">{error}</p>}
      <Button variant="primary" className="w-full" onClick={() => void start()} disabled={busy}>{busy ? "Opening the demo…" : "Open the demo café"}</Button>
    </div>
  );
}
