"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api/client";
import { Icon } from "@/components/ui/Icon";

/**
 * The signed-in person in the top bar (UI phase 1): one button with their initials that opens a small menu — who is
 * signed in and their role, password, account security, help, and sign out. Replaces the loose Password and Sign out
 * links. Escape or a click outside closes it.
 */
export function AccountMenu({ name, roles, canHelp }: { name: string; roles: string[]; canHelp: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    const onClick = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onClick);
    return () => { window.removeEventListener("keydown", onKey); window.removeEventListener("mousedown", onClick); };
  }, [open]);
  const signOut = async () => {
    setBusy(true);
    try { await api("/api/auth/logout", { method: "POST" }); } catch { /* the session is cleared server-side where possible */ }
    router.replace("/login");
    router.refresh();
  };
  const role = roles.join(", ").toLowerCase();
  const item = "flex min-h-11 w-full items-center gap-2.5 rounded-md px-3 py-2 text-left text-sm text-ink-800 hover:bg-ink-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 lg:min-h-0";
  return (
    <div ref={ref} className="relative">
      <button type="button" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)} aria-label={`Account: ${name}`}
        className="flex h-11 items-center gap-2 rounded-lg pl-1 pr-2 hover:bg-ink-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 lg:h-9">
        <span aria-hidden className="flex h-8 w-8 items-center justify-center rounded-full border border-ink-900 bg-vanilla-200 font-display text-xs font-bold uppercase text-ink-900">{initials(name)}</span>
        <span className="hidden text-left text-sm leading-tight xl:block">
          <span className="block font-medium text-ink-900">{name}</span>
          <span className="block text-xs capitalize text-ink-500">{role}</span>
        </span>
        <Icon name="chevronDown" className="h-4 w-4 text-ink-500" />
      </button>
      {open && (
        <div role="menu" aria-label="Account" className="absolute right-0 top-full z-30 mt-1 w-60 rounded-xl border border-ink-200 bg-paper p-1.5 shadow-pop">
          <p className="px-3 py-2 text-sm"><span className="block font-semibold text-ink-900">{name}</span><span className="block text-xs capitalize text-ink-500">{role}</span></p>
          <div className="my-1 border-t border-ink-200" />
          <Link role="menuitem" href="/account/password" onClick={() => setOpen(false)} className={item}><Icon name="shield" className="h-4 w-4 text-ink-500" />Change password</Link>
          <Link role="menuitem" href="/account/security" onClick={() => setOpen(false)} className={item}><Icon name="shield" className="h-4 w-4 text-ink-500" />Account security</Link>
          {canHelp && <Link role="menuitem" href="/settings/support" onClick={() => setOpen(false)} className={item}><Icon name="note" className="h-4 w-4 text-ink-500" />Help &amp; support</Link>}
          <div className="my-1 border-t border-ink-200" />
          <button role="menuitem" type="button" disabled={busy} onClick={signOut} className={`${item} text-bad-700`}><Icon name="logout" className="h-4 w-4" />{busy ? "Signing out…" : "Sign out"}</button>
        </div>
      )}
    </div>
  );
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "–";
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
}
