"use client";

import { useEffect, useRef, useState } from "react";
import { api, describeError } from "@/lib/api/client";
import { formatPhone } from "@/lib/format";
import type { CustomerDTO } from "@/features/pos/types";
import type { CartCustomer } from "@/features/pos/cart";
import { Dialog } from "@/components/ui/Dialog";
import { Button } from "@/components/ui/Button";

/**
 * Phone lookup against /api/customers; creation only for users with customer.manage. A new guest is saved with their
 * name and, when they give them, date of birth, anniversary, e-mail and the channels on which they agree to receive
 * offers (Owner request 2026-11-24). Consent is only ever a box the cashier ticks when the guest says yes.
 */
const RECENT_KEY = "restora.pos.recentGuests";
/** Guests chosen at this counter in this browser tab, newest first (sessionStorage: gone when the tab closes). */
export function recentGuests(): CartCustomer[] {
  try {
    return (JSON.parse(sessionStorage.getItem(RECENT_KEY) ?? "[]") as CartCustomer[]).slice(0, 6);
  } catch {
    return [];
  }
}
export function rememberGuest(c: CartCustomer) {
  try {
    sessionStorage.setItem(RECENT_KEY, JSON.stringify([c, ...recentGuests().filter((x) => x.id !== c.id)].slice(0, 6)));
  } catch {
    /* private window */
  }
}

export function CustomerPicker({ current, canCreate, onSelect: select, onClose }: { current: CartCustomer | null; canCreate: boolean; onSelect: (c: CartCustomer | null) => void; onClose: () => void }) {
  const onSelect = (c: CartCustomer | null) => { if (c) rememberGuest(c); select(c); };
  const [recent] = useState(recentGuests);
  const [phone, setPhone] = useState(current?.phone ?? "");
  const [name, setName] = useState("");
  const [birthday, setBirthday] = useState("");
  const [anniversary, setAnniversary] = useState("");
  const [email, setEmail] = useState("");
  const [consent, setConsent] = useState({ WHATSAPP: false, SMS: false, EMAIL: false });
  const today = new Date().toISOString().slice(0, 10);
  const [results, setResults] = useState<CustomerDTO[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const cleaned = phone.replace(/[^\d+]/g, "");
  // A full mobile number searches by itself (UX fix list 2026-11-25): 10 digits, or 12 with the 91 country code.
  const national = cleaned.replace(/^\+?91(?=\d{10}$)/, "");
  /** What is looked up and saved: the 10-digit number for an Indian mobile, as the counter stores it; else as typed. */
  const lookup = /^[6-9]\d{9}$/.test(national) ? national : cleaned;
  const autoSearched = useRef<string | null>(null);
  useEffect(() => {
    if (/^[6-9]\d{9}$/.test(national) && autoSearched.current !== cleaned && !busy) {
      autoSearched.current = cleaned;
      void search();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a newly completed number triggers a search
  }, [cleaned]);

  async function search() {
    if (cleaned.length < 6) return setError("Enter at least 6 digits");
    setBusy(true);
    setError(null);
    try {
      setResults(await api<CustomerDTO[]>("/api/customers", { query: { phone: lookup } }));
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  }

  async function create() {
    setBusy(true);
    setError(null);
    try {
      const chosen = { WHATSAPP: consent.WHATSAPP, SMS: consent.SMS, EMAIL: consent.EMAIL && Boolean(email.trim()) };
      const c = await api<CustomerDTO>("/api/customers", {
        method: "POST",
        body: {
          name: name.trim(), phone: lookup,
          ...(birthday ? { birthday } : {}), ...(anniversary ? { anniversary } : {}), ...(email.trim() ? { email: email.trim() } : {}),
          ...(Object.values(chosen).some(Boolean) ? { consent: chosen } : {}),
        },
      });
      onSelect({ id: c.id, name: c.name, phone: c.phone });
    } catch (e) {
      setError(describeError(e));
      setBusy(false);
    }
  }

  return (
    <Dialog open onClose={onClose} title="Customer" description="Type the phone number: a full mobile number is looked up by itself" size="sm">
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          void search();
        }}
      >
        <div className="flex gap-2">
          <label className="flex-1">
            <span className="sr-only">Phone</span>
            <input id="customer-phone" name="phone" value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" placeholder="Phone number" data-autofocus className="h-10 w-full rounded-md border border-ink-300 px-3 text-sm" />
          </label>
          <Button type="submit" loading={busy && !name}>Find</Button>
        </div>
        {!phone && recent.length > 0 && (
          <div>
            <p className="mb-1 text-xs font-medium text-ink-600">Recent at this counter</p>
            <div className="flex flex-wrap gap-2">
              {recent.map((g) => (
                <Button key={g.id} size="sm" onClick={() => onSelect(g)}>{g.name}</Button>
              ))}
            </div>
          </div>
        )}
        {error && <p role="alert" className="text-sm text-bad-500">{error}</p>}
        {results && results.length > 0 && (
          <ul className="divide-y divide-ink-100 rounded-md border border-ink-300">
            {results.map((c) => (
              <li key={c.id}>
                <button type="button" onClick={() => onSelect({ id: c.id, name: c.name, phone: c.phone })} className="w-full px-3 py-2 text-left text-sm hover:bg-ink-100">
                  <span className="font-medium">{c.name}</span> <span className="text-ink-600 tabular-nums">{formatPhone(c.phone)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {results && results.length === 0 && (
          canCreate ? (
            <div className="space-y-2 rounded-md border border-ink-300 p-3">
              <p className="text-sm text-ink-700">No customer with this number. Add them?</p>
              <label className="block text-sm">
                Name <span aria-hidden="true" className="text-bad-500">*</span>
                <input id="customer-name" name="name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" className="mt-1 h-10 w-full rounded-md border border-ink-300 px-3 text-sm" />
              </label>
              <div className="grid grid-cols-2 gap-2">
                <label className="block text-sm">
                  Date of birth
                  <input id="customer-birthday" name="birthday" type="date" max={today} value={birthday} onChange={(e) => setBirthday(e.target.value)} className="mt-1 h-10 w-full rounded-md border border-ink-300 px-2 text-sm" />
                </label>
                <label className="block text-sm">
                  Anniversary
                  <input id="customer-anniversary" name="anniversary" type="date" max={today} value={anniversary} onChange={(e) => setAnniversary(e.target.value)} className="mt-1 h-10 w-full rounded-md border border-ink-300 px-2 text-sm" />
                </label>
              </div>
              <label className="block text-sm">
                E-mail <span className="text-ink-500">(optional)</span>
                <input id="customer-email" name="email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="off" className="mt-1 h-10 w-full rounded-md border border-ink-300 px-3 text-sm" />
              </label>
              <fieldset className="rounded-md bg-ink-50 p-2">
                <legend className="px-1 text-sm font-medium text-ink-800">Agrees to receive offers on</legend>
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
                  {([["WHATSAPP", "WhatsApp"], ["SMS", "SMS"], ["EMAIL", "E-mail"]] as const).map(([ch, label]) => (
                    <label key={ch} className="flex items-center gap-1.5">
                      <input type="checkbox" checked={consent[ch] && (ch !== "EMAIL" || Boolean(email.trim()))} disabled={ch === "EMAIL" && !email.trim()} onChange={(e) => setConsent((c) => ({ ...c, [ch]: e.target.checked }))} />
                      {label}
                    </label>
                  ))}
                </div>
                <p className="mt-1 text-xs text-ink-600">Tick only what the guest says yes to. Every offer carries an unsubscribe link.</p>
              </fieldset>
              <Button variant="primary" onClick={create} disabled={!name.trim()} loading={busy}>Add customer</Button>
            </div>
          ) : (
            <p className="text-sm text-ink-500">No customer with this number.</p>
          )
        )}
        {current && (
          <Button variant="ghost" onClick={() => onSelect(null)}>Remove {current.name} from order</Button>
        )}
      </form>
    </Dialog>
  );
}
