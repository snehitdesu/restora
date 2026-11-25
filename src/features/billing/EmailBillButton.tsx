"use client";

import { useState } from "react";
import { api, describeError } from "@/lib/api/client";
import { Button } from "@/components/ui/Button";

/**
 * E-mail this bill to the guest (Owner, 2026-11-19): to the address on the guest's record, or one the guest gives at
 * the counter. Says what the mail server answered; "sent" means the mail server accepted it, not that it was read.
 */
export function EmailBillButton({ orderId, guestEmail }: { orderId: string; /** Masked, e.g. a***@gmail.com, when the guest has one. */ guestEmail: string | null }) {
  const [open, setOpen] = useState(false);
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const send = async (address?: string) => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await api<{ status: string; target: string | null; error: string | null }>(`/api/integrations/orders/${orderId}/email-bill`, { method: "POST", body: address ? { to: address } : {} });
      setMsg(r.status === "FAILED" ? { ok: false, text: `Not sent: ${r.error ?? "the mail server refused it"}` } : { ok: true, text: `Bill e-mailed to ${r.target ?? "the guest"}.` });
      if (r.status !== "FAILED") setOpen(false);
    } catch (e) {
      setMsg({ ok: false, text: describeError(e) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col items-end gap-1 print:hidden" data-testid="email-bill">
      <div className="flex flex-wrap justify-end gap-2">
        {guestEmail && <Button onClick={() => void send()} loading={busy && !open}>E-mail bill to {guestEmail}</Button>}
        <Button onClick={() => setOpen((o) => !o)}>{guestEmail ? "Other address" : "E-mail bill"}</Button>
      </div>
      {open && (
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void send(to.trim()); }}>
          <input aria-label="Guest e-mail address" type="email" required value={to} onChange={(e) => setTo(e.target.value)} placeholder="guest@example.com" className="h-9 w-56 rounded-md border border-ink-200 bg-ink-100 px-2.5 text-sm text-ink-900 focus:bg-paper" />
          <Button type="submit" variant="primary" loading={busy}>Send</Button>
        </form>
      )}
      <p role="status" className={`min-h-4 max-w-xs text-right text-xs ${msg?.ok ? "text-ok-700" : "text-bad-700"}`}>{msg?.text ?? ""}</p>
    </div>
  );
}
