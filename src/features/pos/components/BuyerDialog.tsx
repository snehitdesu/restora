"use client";

/**
 * "GST bill": put a company's GSTIN, name and address on the invoice before the order is paid (the invoice is never
 * edited afterwards: services/invoicing.ts setOrderBuyer). The server checks the GSTIN's check character. Leave the
 * GSTIN empty for a named, address-only bill (an unregistered buyer on a large bill). "Remove" clears the buyer.
 */
import { useState } from "react";
import { api, describeError } from "@/lib/api/client";
import type { OrderDTO } from "@/features/pos/types";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Form";
import { useToast } from "@/components/ui/Toast";

export function BuyerDialog({ order, onClose, onChanged }: { order: OrderDTO; onClose: () => void; onChanged: () => Promise<unknown> }) {
  const toast = useToast();
  const [gstin, setGstin] = useState(order.buyerGstin ?? "");
  const [name, setName] = useState(order.buyerName ?? "");
  const [address, setAddress] = useState(order.buyerAddress ?? "");
  const [busy, setBusy] = useState<"save" | "remove" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const has = Boolean(order.buyerGstin || order.buyerName || order.buyerAddress);

  async function send(body: { gstin: string | null; name: string | null; address: string | null }, kind: "save" | "remove", done: string) {
    setBusy(kind);
    setError(null);
    try {
      await api(`/api/orders/${order.id}/buyer`, { method: "POST", body });
      await onChanged();
      toast.show(done, "ok");
      onClose();
    } catch (e) {
      setError(describeError(e));
      setBusy(null);
    }
  }
  const save = () => send({ gstin: gstin.trim().toUpperCase() || null, name: name.trim() || null, address: address.trim() || null }, "save", "Buyer details saved");

  return (
    <Dialog open onClose={onClose} title="GST bill" size="sm" description="For a company or a GST-registered buyer. Set it before payment: the invoice cannot be changed afterwards."
      footer={<>
        {has && <Button onClick={() => void send({ gstin: null, name: null, address: null }, "remove", "Buyer removed")} loading={busy === "remove"} disabled={busy !== null}>Remove</Button>}
        <Button variant="primary" onClick={() => void save()} loading={busy === "save"} disabled={busy !== null || !(gstin.trim() || name.trim())}>Save</Button>
      </>}>
      <div className="space-y-3">
        {error && <p role="alert" className="rounded-md border border-bad-100 bg-bad-50 px-3 py-2 text-sm text-bad-700">{error}</p>}
        <label className="block text-sm font-medium">Buyer GSTIN
          <Input value={gstin} onChange={(e) => setGstin(e.target.value.toUpperCase())} maxLength={15} placeholder="15 characters, e.g. 37ABCDE1234F1Z5" autoCapitalize="characters" spellCheck={false} />
        </label>
        <label className="block text-sm font-medium">Company or buyer name
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
        </label>
        <label className="block text-sm font-medium">Address <span className="font-normal text-ink-500">(needed for an unregistered buyer on a bill of ₹50,000 or more)</span>
          <Input value={address} onChange={(e) => setAddress(e.target.value)} maxLength={300} />
        </label>
      </div>
    </Dialog>
  );
}
