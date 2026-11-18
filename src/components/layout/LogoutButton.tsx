"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api/client";
import { Icon } from "@/components/ui/Icon";

export function LogoutButton({ dark = false }: { dark?: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        try {
          await api("/api/auth/logout", { method: "POST" });
        } catch {
          /* the session is cleared server-side where possible; leave regardless */
        }
        router.replace("/login");
        router.refresh();
      }}
      className={`inline-flex h-11 min-w-11 items-center justify-center gap-1.5 rounded-lg px-2.5 text-sm lg:h-9 lg:min-w-0 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 ${dark ? "text-white/80 hover:bg-white/10" : "text-ink-700 hover:bg-ink-100"}`}
    >
      <Icon name="logout" /> <span className="sr-only sm:not-sr-only">{busy ? "Signing out…" : "Sign out"}</span>
    </button>
  );
}
