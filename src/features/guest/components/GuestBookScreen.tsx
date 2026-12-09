"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { request, ApiError } from "@/lib/api/client";
import { useStorefront } from "@/features/guest/storefront";
import { OfflineBanner, TopBar } from "@/features/guest/components/Chrome";
import { Alert, Spinner } from "@/features/guest/components/Bits";
import { SfIcon } from "@/features/guest/components/SfIcon";

type Info = {
  restaurantName: string; outletName: string; phone: string | null; timezone: string;
  open: string | null; close: string | null; opensAt: string | null; closesAt: string | null;
  minLeadMinutes: number; maxDaysAhead: number; maxPartySize: number; slotMinutes: number;
  privacyNoticeVersion: string; bookingOpen: boolean; message: string | null;
};
type Done = { reference: string; when: string; partySize: number; message: string };

const pad = (n: number) => String(n).padStart(2, "0");
const toMin = (hhmm: string | null) => (hhmm ? Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3)) : null);
const label = (m: number) => { const h = Math.floor(m / 60); return `${((h + 11) % 12) + 1}:${pad(m % 60)} ${h < 12 ? "AM" : "PM"}`; };

/** Time options on the slot step, inside opening hours when the outlet has a same-day window. */
export function timeOptions(info: Pick<Info, "opensAt" | "closesAt" | "slotMinutes">): Array<{ value: string; text: string }> {
  const open = toMin(info.opensAt), close = toMin(info.closesAt);
  const same = open !== null && close !== null && open < close;
  const from = same ? open : 0;
  const to = same ? close - 30 : 24 * 60 - info.slotMinutes;
  const out: Array<{ value: string; text: string }> = [];
  for (let m = from; m <= to; m += info.slotMinutes) out.push({ value: `${pad(Math.floor(m / 60))}:${pad(m % 60)}`, text: label(m) });
  return out;
}

export function GuestBookScreen() {
  const { token, base } = useStorefront();
  const [info, setInfo] = useState<Info | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [party, setParty] = useState(2);
  const [date, setDate] = useState("");
  const [time, setTime] = useState("");
  const [notes, setNotes] = useState("");
  const [accept, setAccept] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Done | null>(null);

  useEffect(() => {
    let live = true;
    request<Info>(`/api/qr/t/${encodeURIComponent(token)}/reservation-info`).then((i) => live && setInfo(i)).catch(() => live && setLoadError(true));
    return () => { live = false; };
  }, [token]);

  const options = useMemo(() => (info ? timeOptions(info) : []), [info]);
  // Dates are offered from today; the server enforces the lead time and the opening hours.
  const today = useMemo(() => new Date().toLocaleDateString("en-CA", { timeZone: info?.timezone }), [info?.timezone]);
  const last = useMemo(() => new Date(Date.now() + (info?.maxDaysAhead ?? 30) * 86_400_000).toLocaleDateString("en-CA", { timeZone: info?.timezone }), [info]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!info || busy) return;
    setBusy(true);
    setError(null);
    try {
      setDone(await request<Done>(`/api/qr/t/${encodeURIComponent(token)}/reservations`, { method: "POST", body: { guestName: name, phone, partySize: party, date, time, notes: notes || undefined, acceptPrivacy: accept } }));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "We could not send your request. Please check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <TopBar />
      <OfflineBanner />
      <main className="sf-wrap" style={{ paddingBottom: 24 }}>
        <div className="sf-page-head">
          <Link prefetch href={base} className="sf-back" aria-label="Back to the menu"><SfIcon name="back" /></Link>
          <div>
            <h1 className="sf-page-title">Request a table</h1>
            <p className="sf-page-sub">{info ? `${info.restaurantName}${info.outletName ? ` · ${info.outletName}` : ""}` : "No sign-up needed."}</p>
          </div>
        </div>

        {loadError && <Alert tone="bad" role="alert">We could not load the booking form. Please try again, or ask our staff.</Alert>}
        {!info && !loadError && <Spinner label="Loading" />}

        {info && done && (
          <section className="sf-card" aria-live="polite" data-testid="booking-done">
            <h2 className="sf-card-title">Request sent</h2>
            <p>{done.message}</p>
            <p className="sf-hint">Your reference: <b>{done.reference}</b>. Keep it in case you call the restaurant.</p>
            <Link href={base} className="sf-btn sf-btn-primary" style={{ marginTop: 12 }}>Back to the menu</Link>
          </section>
        )}

        {info && !done && !info.bookingOpen && (
          <Alert tone="warn" role="status">{info.message}{info.phone ? <> Call <a href={`tel:${info.phone.replace(/[^\d+]/g, "")}`}>{info.phone}</a>.</> : null}</Alert>
        )}

        {info && !done && info.bookingOpen && (
          <form className="sf-card" onSubmit={submit} aria-label="Table request">
            <p className="sf-hint">This is a request, not a confirmed table. The restaurant will confirm it, usually by phone.{info.open && info.close ? ` We take bookings between ${info.open} and ${info.close}.` : ""}</p>
            <label className="sf-field"><span className="sf-label">Your name</span>
              <input className="sf-input" name="name" autoComplete="name" required minLength={2} maxLength={80} value={name} onChange={(e) => setName(e.target.value)} /></label>
            <label className="sf-field"><span className="sf-label">Mobile number</span>
              <input className="sf-input" name="phone" type="tel" inputMode="tel" autoComplete="tel" required maxLength={20} placeholder="10-digit mobile number" value={phone} onChange={(e) => setPhone(e.target.value)} /></label>
            <label className="sf-field"><span className="sf-label">How many people</span>
              <input className="sf-input" name="party" type="number" min={1} max={info.maxPartySize} required value={party} onChange={(e) => setParty(Number(e.target.value))} />
              <small className="sf-hint">For more than {info.maxPartySize}, please call the restaurant.</small></label>
            <label className="sf-field"><span className="sf-label">Date</span>
              <input className="sf-input" name="date" type="date" required min={today} max={last} value={date} onChange={(e) => setDate(e.target.value)} /></label>
            <label className="sf-field"><span className="sf-label">Time</span>
              <select className="sf-input" name="time" required value={time} onChange={(e) => setTime(e.target.value)}>
                <option value="">Choose a time</option>
                {options.map((o) => <option key={o.value} value={o.value}>{o.text}</option>)}
              </select>
              <small className="sf-hint">Please book at least {info.minLeadMinutes / 60} hour ahead.</small></label>
            <label className="sf-field"><span className="sf-label">Anything we should know <small>Optional</small></span>
              <textarea className="sf-input" name="notes" rows={2} maxLength={300} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Birthday, high chair, allergies…" /></label>
            <label className="sf-field" style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
              <input type="checkbox" name="privacy" required checked={accept} onChange={(e) => setAccept(e.target.checked)} />
              <span className="sf-hint" style={{ margin: 0 }}>
                I agree that {info.restaurantName} may use my name and mobile number only to handle this table request and contact me about it. They will not use it for offers unless I agree separately.
              </span>
            </label>
            {error && <Alert tone="bad" role="alert">{error}</Alert>}
            <button type="submit" className="sf-btn sf-btn-primary sf-btn-lg sf-btn-block" disabled={busy || !name || !phone || !date || !time || !accept}>
              {busy ? "Sending…" : "Send request"}
            </button>
          </form>
        )}
      </main>
    </div>
  );
}
