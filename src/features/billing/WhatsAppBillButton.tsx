"use client";

import { useState } from "react";
import { api, describeError } from "@/lib/api/client";
import { Button } from "@/components/ui/Button";

/**
 * Send this bill on WhatsApp (Owner request 2026-11-24): opens a WhatsApp chat with the guest, the bill already
 * written; staff press Send on the restaurant's own WhatsApp. To the guest's number, or one the guest gives.
 * The tab is opened at the click (browsers block a window opened later), then pointed at the chat.
 */
export function WhatsAppBillButton({ orderId, guestPhone }: { orderId: string; /** Masked, e.g. +91******3210, when the guest has one. */ guestPhone: string | null }) {
  const [open, setOpen] = useState(false);
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const send = async (number?: string) => {
    const tab = window.open("", "_blank");
    setBusy(true);
    setMsg(null);
    try {
      const r = await api<{ link: string; target: string }>(`/api/integrations/orders/${orderId}/whatsapp-bill`, { method: "POST", body: number ? { to: number } : {} });
      if (tab) {
        tab.opener = null;
        tab.location.href = r.link;
      } else window.location.href = r.link;
      setMsg({ ok: true, text: `WhatsApp opened for ${r.target}: press Send there.` });
      setOpen(false);
    } catch (e) {
      tab?.close();
      setMsg({ ok: false, text: describeError(e) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col items-end gap-1 print:hidden" data-testid="whatsapp-bill">
      <div className="flex flex-wrap justify-end gap-2">
        {guestPhone && <Button onClick={() => void send()} loading={busy && !open}>WhatsApp bill to {guestPhone}</Button>}
        <Button onClick={() => setOpen((o) => !o)}>{guestPhone ? "Other number" : "WhatsApp bill"}</Button>
      </div>
      {open && (
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void send(to.trim()); }}>
          <input aria-label="Guest WhatsApp number" type="tel" inputMode="tel" required value={to} onChange={(e) => setTo(e.target.value)} placeholder="+91 98765 43210" className="h-9 w-48 rounded-md border border-ink-200 bg-ink-100 px-2.5 text-sm text-ink-900 focus:bg-paper" />
          <Button type="submit" variant="primary" loading={busy}>Open WhatsApp</Button>
        </form>
      )}
      <p role="status" className={`min-h-4 max-w-xs text-right text-xs ${msg?.ok ? "text-ok-700" : "text-bad-700"}`}>{msg?.text ?? ""}</p>
    </div>
  );
}
