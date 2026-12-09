"use client";

/**
 * Reservations + waitlist for the selected outlet. Every status change, edit, table assignment and seating is one call to
 * the reservation service, which enforces the transition table, table capacity, double-booking locks, "table free right
 * now" and the version the screen showed (a booking someone else changed meanwhile is refused, never overwritten). The UI
 * offers only the steps the shared transition table allows from the current status. Late guests are flagged here and
 * staff are told once by notification; nothing is cancelled or marked no-show without a person deciding.
 */
import { useMemo, useState } from "react";
import { api, describeError } from "@/lib/api/client";
import { useQuery, usePaged } from "@/lib/hooks/useApi";
import { useShell, useOutletId } from "@/lib/shellContext";
import { formatDateTime, formatElapsed, isoDay, shortRef, humanize } from "@/lib/format";
import { businessDayRange } from "@/domain/time";
import { ReservationStatus, ReservationSource, RESERVATION_TRANSITIONS, WAITLIST_TRANSITIONS, type WaitlistStatus } from "@/constants/enums";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { Dialog } from "@/components/ui/Dialog";
import { Field, FormDialog, Input, Select, Textarea, opt } from "@/components/ui/Form";
import { DataTable, Pager } from "@/components/ui/Table";
import { PageHeader, StatusBadge, Stat, Tabs } from "@/components/ui/Page";
import { FilterBar, SelectFilter } from "@/components/ui/Filters";
import { ActionButton } from "@/components/ui/Confirm";
import { useToast } from "@/components/ui/Toast";

type TableRow = { id: string; code: string; capacity: number; status: string; floor?: { name: string } | null };
export type Reservation = {
  id: string; customerId: string | null; customer?: { name: string; phone: string | null } | null; tableId: string | null; partySize: number; reservedAt: string; status: ReservationStatus;
  notes: string | null; guestName?: string | null; guestPhone?: string | null; staffNotes?: string | null; source?: string | null; durationMins?: number; endsAt?: string;
  late?: boolean; minutesLate?: number | null; cancelReason?: string | null; arrivedAt?: string | null; seatedAt?: string | null; updatedAt?: string;
};
type ReservationPage = { items: Reservation[]; nextCursor: string | null; graceMins: number; defaultDurationMins: number };
type WaitEntry = { id: string; customerName: string; phone: string | null; partySize: number; status: WaitlistStatus; estWaitMins: number; createdAt: string; notifiedAt: string | null; notifyCount: number };
type History = { events: Array<{ id: string; action: string; at: string; by: string; before: Record<string, unknown> | null; after: Record<string, unknown> | null }>; guestHistory: Array<{ id: string; reservedAt: string; partySize: number; status: string }> };

const DURATIONS = [30, 45, 60, 75, 90, 105, 120, 150, 180, 240];
const SOURCE_LABEL: Record<string, string> = { PHONE: "Phone", COUNTER: "At the counter", WALK_IN: "Walk-in", WAITLIST: "Waitlist", ONLINE: "Online", OTHER: "Other" };
const guestOf = (r: Reservation) => r.customer?.name ?? r.guestName ?? null;
const phoneOf = (r: Reservation) => r.customer?.phone ?? r.guestPhone ?? null;
const hhmm = (v: string | Date, tz?: string) => new Intl.DateTimeFormat("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: tz }).format(new Date(v));
/** A datetime-local value (the computer's own clock) for an instant. */
const toLocalInput = (v: string | Date) => { const d = new Date(v); const p = (n: number) => String(n).padStart(2, "0"); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`; };

function useTables(outletId: string | null) {
  return useQuery<TableRow[]>(outletId ? "/api/master/tables" : null, { outletId: outletId ?? undefined });
}

function TableSelect({ tables, value, onChange, partySize, required }: { tables: TableRow[]; value: string; onChange: (v: string) => void; partySize: number; required?: boolean }) {
  return (
    <Select value={value} onChange={(e) => onChange(e.target.value)} required={required}>
      <option value="">{required ? "Select table…" : "No table yet"}</option>
      {tables.map((t) => (
        <option key={t.id} value={t.id} disabled={t.capacity < partySize}>
          {t.code} · seats {t.capacity}{t.floor?.name ? ` · ${t.floor.name}` : ""} · {t.status.toLowerCase().replace(/_/g, " ")}{t.capacity < partySize ? " (too small)" : ""}
        </option>
      ))}
    </Select>
  );
}

function DurationSelect({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const options = DURATIONS.includes(Number(value)) || !value ? DURATIONS : [...DURATIONS, Number(value)].sort((a, b) => a - b);
  return (
    <Select value={value} onChange={(e) => onChange(e.target.value)}>
      {options.map((m) => <option key={m} value={m}>{m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`}</option>)}
    </Select>
  );
}

// ============================================================
// Booking: create and edit / reschedule (one form)
// ============================================================

function BookingDialog({ booking, defaultDuration, onClose, onDone }: { booking?: Reservation; defaultDuration: number; onClose: () => void; onDone: () => void }) {
  const outletId = useOutletId();
  const tables = useTables(outletId);
  const editing = !!booking;
  const seated = booking?.status === "SEATED";
  const arrived = booking?.status === "ARRIVED";
  const [name, setName] = useState(booking ? guestOf(booking) ?? "" : "");
  const [phone, setPhone] = useState(booking ? phoneOf(booking) ?? "" : "");
  const [partySize, setPartySize] = useState(String(booking?.partySize ?? 2));
  const [at, setAt] = useState(booking ? toLocalInput(booking.reservedAt) : "");
  const [duration, setDuration] = useState(String(booking?.durationMins ?? defaultDuration));
  const [tableId, setTableId] = useState(booking?.tableId ?? "");
  const [source, setSource] = useState(booking?.source ?? "PHONE");
  const [notes, setNotes] = useState(booking?.notes ?? "");
  const [staffNotes, setStaffNotes] = useState(booking?.staffNotes ?? "");
  const submit = async () => {
    // Link a known customer by phone (never creates one): anyone else is a name-only guest.
    let customerId: string | undefined;
    if (!booking?.customerId && phone.trim()) {
      const found = await api<Array<{ id: string }>>("/api/customers", { query: { phone: phone.trim() } }).catch(() => []);
      if (found[0]) customerId = found[0].id;
    }
    if (editing) {
      const linked = !!booking!.customerId;
      return api(`/api/reservations/${booking!.id}`, {
        method: "PATCH",
        body: {
          expectedUpdatedAt: booking!.updatedAt,
          durationMins: Number(duration),
          notes: notes.trim() || null,
          staffNotes: staffNotes.trim() || null,
          ...(seated ? {} : { partySize: Number(partySize), tableId: tableId || null }),
          ...(seated || arrived ? {} : { reservedAt: at ? new Date(at).toISOString() : undefined }),
          ...(linked ? {} : { guestName: name.trim() || null, guestPhone: phone.trim() || null, ...(customerId ? { customerId } : {}) }),
          ...(source ? { source } : {}),
        },
      });
    }
    return api("/api/reservations", {
      method: "POST",
      body: { outletId, customerId, guestName: opt(name), guestPhone: opt(phone), partySize: Number(partySize), reservedAt: at ? new Date(at).toISOString() : undefined, durationMins: Number(duration), tableId: opt(tableId), source, notes: opt(notes), staffNotes: opt(staffNotes) },
    });
  };
  return (
    <FormDialog open onClose={onClose} title={editing ? `Edit booking — ${guestOf(booking!) ?? "guest"}` : "New reservation"} size="lg" submitLabel={editing ? "Save changes" : "Book"} onSubmit={submit} onDone={onDone}
      description={seated ? "The party is seated: you can change how long they stay and the notes." : "The table is held for the whole stay; a time that overlaps another booking is refused."}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Guest name" name="guestName" required={!phone.trim()} hint="No customer profile needed"><Input value={name} onChange={(e) => setName(e.target.value)} required={!phone.trim() && !booking?.customerId} maxLength={120} disabled={!!booking?.customerId} /></Field>
        <Field label="Phone" name="guestPhone" hint="Links a known customer"><Input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={20} disabled={!!booking?.customerId} /></Field>
        <Field label="Party size" name="partySize" required><Input type="number" inputMode="numeric" min={1} step={1} required value={partySize} onChange={(e) => setPartySize(e.target.value)} disabled={seated} /></Field>
        <Field label="Date & time" name="reservedAt" required><Input type="datetime-local" required value={at} onChange={(e) => setAt(e.target.value)} disabled={seated || arrived} /></Field>
        <Field label="Hold the table for" name="durationMins"><DurationSelect value={duration} onChange={setDuration} /></Field>
        <Field label="Booked by" name="source">
          <Select value={source} onChange={(e) => setSource(e.target.value)}>{ReservationSource.values.filter((s) => s !== "WAITLIST").map((s) => <option key={s} value={s}>{SOURCE_LABEL[s]}</option>)}</Select>
        </Field>
      </div>
      {!seated && <Field label="Table" name="tableId"><TableSelect tables={tables.data ?? []} value={tableId} onChange={setTableId} partySize={Number(partySize) || 1} /></Field>}
      <Field label="Special requests" name="notes" hint="Printed on the first kitchen ticket at the table"><Textarea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} /></Field>
      <Field label="Staff notes" name="staffNotes" hint="Only staff see these"><Textarea value={staffNotes} onChange={(e) => setStaffNotes(e.target.value)} maxLength={1000} /></Field>
    </FormDialog>
  );
}

function WalkInDialog({ defaultDuration, onClose, onDone }: { defaultDuration: number; onClose: () => void; onDone: () => void }) {
  const outletId = useOutletId();
  const tables = useTables(outletId);
  const [name, setName] = useState("");
  const [partySize, setPartySize] = useState("2");
  const [tableId, setTableId] = useState("");
  const [duration, setDuration] = useState(String(defaultDuration));
  const free = (tables.data ?? []).filter((t) => t.status === "AVAILABLE" || t.status === "RESERVED");
  return (
    <FormDialog open onClose={onClose} title="Seat a walk-in" submitLabel="Seat now" description="Seats the party now at a free table. A table booked for someone arriving soon is refused."
      onSubmit={() => api("/api/reservations/walk-in", { method: "POST", body: { outletId, tableId, partySize: Number(partySize), guestName: opt(name), durationMins: Number(duration) } })} onDone={onDone}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Name" name="guestName"><Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} /></Field>
        <Field label="Party size" name="partySize" required><Input type="number" inputMode="numeric" min={1} step={1} required value={partySize} onChange={(e) => setPartySize(e.target.value)} /></Field>
        <Field label="Stay" name="durationMins"><DurationSelect value={duration} onChange={setDuration} /></Field>
      </div>
      <Field label="Table" name="tableId" required><TableSelect tables={free} value={tableId} onChange={setTableId} partySize={Number(partySize) || 1} required /></Field>
    </FormDialog>
  );
}

function TableDialog({ title, submitLabel, partySize, initial, onSubmit, onClose, onDone }: { title: string; submitLabel: string; partySize: number; initial?: string | null; onSubmit: (tableId: string) => Promise<unknown>; onClose: () => void; onDone: () => void }) {
  const outletId = useOutletId();
  const tables = useTables(outletId);
  const [tableId, setTableId] = useState(initial ?? "");
  return (
    <FormDialog open onClose={onClose} title={title} submitLabel={submitLabel} onSubmit={() => onSubmit(tableId)} onDone={onDone}>
      <Field label="Table" name="tableId" required><TableSelect tables={tables.data ?? []} value={tableId} onChange={setTableId} partySize={partySize} required /></Field>
    </FormDialog>
  );
}

const EVENT_LABEL = (e: History["events"][number]) => {
  const a = e.after ?? {};
  if (e.action === "CREATE") return "Booked";
  if (a.lateFlagged) return `Flagged late (${a.minutesLate} min)`;
  if (a.status) return `${humanize(String(a.status))}${a.reason ? ` — ${a.reason}` : ""}`;
  if (a.rescheduled) return "Rescheduled";
  if ("tableId" in a) return "Table changed";
  return "Edited";
};

function HistoryDialog({ booking, onClose }: { booking: Reservation; onClose: () => void }) {
  const { outlet } = useShell();
  const q = useQuery<History>(`/api/reservations/${booking.id}/history`);
  return (
    <Dialog open onClose={onClose} title={`History — ${guestOf(booking) ?? "guest"}`} size="lg">
      {q.loading && !q.data ? <p className="text-sm text-ink-500">Loading…</p> : q.error ? <p className="text-sm text-bad-600">{describeError(q.error)}</p> : (
        <div className="space-y-4">
          <ol className="space-y-1 text-sm" aria-label="Changes to this booking">
            {q.data!.events.map((e) => <li key={e.id} className="flex justify-between gap-3"><span>{EVENT_LABEL(e)}</span><span className="text-ink-500">{formatDateTime(e.at, outlet?.timezone)} · {e.by}</span></li>)}
          </ol>
          <div>
            <h3 className="mb-1 text-sm font-semibold text-ink-900">This guest&apos;s other bookings</h3>
            {q.data!.guestHistory.length ? (
              <ul className="space-y-1 text-sm">{q.data!.guestHistory.map((g) => <li key={g.id} className="flex justify-between gap-3"><span>{formatDateTime(g.reservedAt, outlet?.timezone)} · party of {g.partySize}</span><StatusBadge status={g.status} /></li>)}</ul>
            ) : <p className="text-sm text-ink-500">None on record.</p>}
          </div>
        </div>
      )}
    </Dialog>
  );
}

/** A guest's own table request that staff have not confirmed yet. */
export function isOnlineRequest(r: Pick<Reservation, "source" | "status">): boolean {
  return r.source === "ONLINE" && r.status === "BOOKED";
}

function ReservationActions({ r, defaultDuration, onDone }: { r: Reservation; defaultDuration: number; onDone: () => void }) {
  const [dialog, setDialog] = useState<"seat" | "edit" | "history" | null>(null);
  const next = RESERVATION_TRANSITIONS[r.status] ?? [];
  const version = r.updatedAt ? { expectedUpdatedAt: r.updatedAt } : {};
  const post = (path: string, body?: Record<string, unknown>) => () => api(`/api/reservations/${r.id}/${path}`, { method: "POST", body: { ...version, ...(body ?? {}) } });
  const editable = ["BOOKED", "CONFIRMED", "ARRIVED", "SEATED"].includes(r.status);
  const needsConfirming = isOnlineRequest(r);
  return (
    <div className="flex flex-wrap justify-end gap-1" onClick={(e) => e.stopPropagation()}>
      {/* A guest's online request is answered first: confirm it (usually after a phone call). Check-in and Seat come after. */}
      {needsConfirming && next.includes("CONFIRMED") && <ActionButton size="sm" variant="primary" action={post("confirm")} success="Request confirmed" onDone={onDone}>Confirm request</ActionButton>}
      {!needsConfirming && next.includes("ARRIVED") && <ActionButton size="sm" action={post("check-in")} success="Checked in" onDone={onDone}>Check in</ActionButton>}
      {!needsConfirming && next.includes("SEATED") && <Button size="sm" variant="primary" onClick={() => setDialog("seat")}>Seat</Button>}
      {!needsConfirming && next.includes("CONFIRMED") && <ActionButton size="sm" action={post("confirm")} success="Reservation confirmed" onDone={onDone}>Confirm</ActionButton>}
      {next.includes("COMPLETED") && <ActionButton size="sm" variant="success" action={post("complete")} success="Party left — reservation completed" onDone={onDone}>Complete</ActionButton>}
      {editable && <Button size="sm" onClick={() => setDialog("edit")}>{r.status === "SEATED" ? "Stay / notes" : "Edit"}</Button>}
      {next.includes("NO_SHOW") && <ActionButton size="sm" action={post("no-show")} confirm={{ title: "Mark as no-show?", message: `${guestOf(r) ?? "The guest"} did not come. The table's time is released.` }} success="Marked no-show" onDone={onDone}>No-show</ActionButton>}
      {next.includes("CANCELLED") && <ActionButton size="sm" variant="danger" action={(reason) => post("cancel", reason ? { reason } : {})()} confirm={{ title: "Cancel reservation?", message: "The booking is cancelled and the table's time released.", danger: true, confirmLabel: "Cancel reservation", note: true, noteLabel: "Reason" }} success="Reservation cancelled" onDone={onDone}>Cancel</ActionButton>}
      <Button size="sm" variant="ghost" onClick={() => setDialog("history")} aria-label={`History of ${guestOf(r) ?? "this booking"}`}><Icon name="clock" /></Button>
      {dialog === "seat" && <TableDialog title="Seat party" submitLabel="Seat" partySize={r.partySize} initial={r.tableId} onSubmit={(tableId) => post("seat", { tableId })()} onClose={() => setDialog(null)} onDone={onDone} />}
      {dialog === "edit" && <BookingDialog booking={r} defaultDuration={defaultDuration} onClose={() => setDialog(null)} onDone={() => { setDialog(null); onDone(); }} />}
      {dialog === "history" && <HistoryDialog booking={r} onClose={() => setDialog(null)} />}
    </div>
  );
}

// ============================================================
// Timeline: one row per table, the day's bookings as bars
// ============================================================

function Timeline({ rows, tables, day, tz, onPick }: { rows: Reservation[]; tables: TableRow[]; day: { start: Date; end: Date }; tz?: string; onPick: (r: Reservation) => void }) {
  const live = rows.filter((r) => !["CANCELLED", "NO_SHOW"].includes(r.status));
  // From the earliest booking (no later than 10:00) to the last one's end (at least 23:00, at most 06:00 the next day).
  const hour = 3600_000;
  const starts = live.map((r) => new Date(r.seatedAt && r.status === "SEATED" ? r.seatedAt : r.reservedAt).getTime());
  const ends = live.map((r) => new Date(r.endsAt ?? r.reservedAt).getTime());
  const from = Math.max(day.start.getTime(), Math.min(day.start.getTime() + 10 * hour, ...starts.map((s) => Math.floor((s - day.start.getTime()) / hour) * hour + day.start.getTime())));
  const to = Math.min(day.end.getTime() + 6 * hour, Math.max(day.start.getTime() + 23 * hour, ...ends.map((e) => Math.ceil((e - day.start.getTime()) / hour) * hour + day.start.getTime())));
  const span = to - from;
  const ticks: number[] = [];
  for (let t = from; t <= to; t += hour) ticks.push(t);
  const pct = (t: number) => `${Math.max(0, Math.min(100, ((t - from) / span) * 100))}%`;
  const unassigned = live.filter((r) => !r.tableId);
  const now = Date.now();
  return (
    <div className="overflow-x-auto rounded-xl border border-ink-200/70 bg-paper shadow-card" data-testid="reservation-timeline">
      <div className="min-w-[720px]">
        <div className="relative ml-20 h-6 border-b border-ink-100 text-[11px] text-ink-500">
          {ticks.map((t) => <span key={t} className="absolute -translate-x-1/2" style={{ left: pct(t) }}>{hhmm(new Date(t), tz)}</span>)}
        </div>
        {tables.map((t) => {
          const mine = live.filter((r) => r.tableId === t.id);
          return (
            <div key={t.id} className="relative flex h-10 items-center border-b border-ink-100 last:border-0">
              <div className="w-20 shrink-0 px-2 text-xs font-medium text-ink-800">{t.code}<span className="block text-[10px] font-normal text-ink-500">seats {t.capacity}</span></div>
              <div className="relative h-full flex-1">
                {now >= from && now <= to && <div className="absolute inset-y-0 w-px bg-bad-400" style={{ left: pct(now) }} aria-hidden />}
                {mine.map((r) => {
                  const s = new Date(r.status === "SEATED" && r.seatedAt ? r.seatedAt : r.reservedAt).getTime();
                  const e = new Date(r.endsAt ?? s + 90 * 60000).getTime();
                  const tone = r.late ? "border-bad-300 bg-bad-50 text-bad-800" : r.status === "SEATED" ? "border-brand-300 bg-brand-50 text-brand-800" : r.status === "ARRIVED" ? "border-warn-200 bg-warn-50 text-warn-800" : r.status === "COMPLETED" ? "border-ink-200 bg-ink-50 text-ink-500" : "border-ok-200 bg-ok-50 text-ok-800";
                  return (
                    <button key={r.id} type="button" onClick={() => onPick(r)} title={`${guestOf(r) ?? "Guest"} · ${r.partySize} · ${hhmm(r.reservedAt, tz)}–${hhmm(new Date(e), tz)}`}
                      className={`absolute inset-y-1 overflow-hidden truncate rounded border px-1 text-left text-[11px] ${tone}`} style={{ left: pct(s), width: `calc(${pct(e)} - ${pct(s)})` }}>
                      {hhmm(r.reservedAt, tz)} {guestOf(r) ?? "Guest"} ({r.partySize}){r.late ? " · late" : ""}{e > day.end.getTime() ? " →" : ""}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
        {unassigned.length > 0 && (
          <div className="border-t border-ink-200 px-2 py-2 text-xs text-ink-600">
            No table yet: {unassigned.map((r) => <button key={r.id} type="button" className="mr-2 underline" onClick={() => onPick(r)}>{hhmm(r.reservedAt, tz)} {guestOf(r) ?? "Guest"} ({r.partySize})</button>)}
          </div>
        )}
      </div>
    </div>
  );
}

function SettingsDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const outletId = useOutletId();
  const q = useQuery<{ durationMins: number; graceMins: number }>("/api/reservations/settings", { outletId });
  const [duration, setDuration] = useState<string | null>(null);
  const [grace, setGrace] = useState<string | null>(null);
  const d = duration ?? String(q.data?.durationMins ?? 90);
  const g = grace ?? String(q.data?.graceMins ?? 15);
  return (
    <FormDialog open onClose={onClose} title="Booking settings" submitLabel="Save" description="New bookings hold their table for the default time. Existing bookings keep the time they were made with."
      onSubmit={() => api("/api/reservations/settings", { method: "PATCH", query: { outletId }, body: { durationMins: Number(d), graceMins: Number(g) } })} onDone={onDone}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Default stay" name="durationMins"><DurationSelect value={d} onChange={setDuration} /></Field>
        <Field label="Late after (minutes)" name="graceMins" hint="Staff are told once; the booking is never cancelled by itself"><Input type="number" inputMode="numeric" min={0} max={240} step={1} value={g} onChange={(e) => setGrace(e.target.value)} /></Field>
      </div>
    </FormDialog>
  );
}

type View = "today" | "upcoming" | "late" | "all";

function Bookings() {
  const { outletId, outlet, can } = useShell();
  const tz = outlet?.timezone;
  const [view, setView] = useState<View>("today");
  const [day, setDay] = useState(isoDay(new Date(), tz));
  const [status, setStatus] = useState("");
  const [layout, setLayout] = useState<"list" | "timeline">("list");
  const [dialog, setDialog] = useState<"new" | "walk-in" | "settings" | null>(null);
  const [picked, setPicked] = useState<Reservation | null>(null);
  const tables = useTables(outletId);
  const bounds = useMemo(() => businessDayRange(day, tz ?? "Asia/Kolkata"), [day, tz]);
  const now = useMemo(() => new Date(), [view, day]); // eslint-disable-line react-hooks/exhaustive-deps
  const query = view === "today" || view === "all"
    ? { from: bounds.start.toISOString(), to: new Date(bounds.end.getTime() - 1).toISOString(), status: status || undefined }
    : view === "upcoming"
      ? { from: new Date(now.getTime() - 60 * 60000).toISOString(), active: "1" }
      : { from: new Date(now.getTime() - 12 * 3600_000).toISOString(), to: now.toISOString(), active: "1" };
  const list = usePaged<Reservation>(outletId ? "/api/reservations" : null, { outletId: outletId ?? undefined, ...query }, view === "today" || layout === "timeline" ? 200 : 25);
  const meta = useQuery<ReservationPage>(outletId ? "/api/reservations" : null, { outletId: outletId ?? undefined, take: 1 });
  const defaultDuration = meta.data?.defaultDurationMins ?? 90;
  const rows = view === "late" ? list.items.filter((r) => r.late) : list.items;
  const late = list.items.filter((r) => r.late);
  const tableCode = (id: string | null) => (id ? tables.data?.find((t) => t.id === id)?.code ?? `#${shortRef(id)}` : "—");
  const covers = rows.filter((r) => r.status !== "CANCELLED" && r.status !== "NO_SHOW").reduce((a, r) => a + r.partySize, 0);
  return (
    <>
      {late.length > 0 && view !== "late" && (
        <div role="alert" className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-bad-200 bg-bad-50 px-3 py-2 text-sm text-bad-800">
          <span><strong>{late.length === 1 ? "1 guest is" : `${late.length} guests are`} late:</strong> {late.map((r) => `${guestOf(r) ?? "Guest"} (${r.minutesLate} min, ${tableCode(r.tableId)})`).join(", ")}. Seat them, call them, or cancel / mark no-show — nothing happens on its own.</span>
          <Button size="sm" onClick={() => setView("late")}>Show late</Button>
        </div>
      )}
      <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
        <FilterBar>
          <Tabs label="Bookings view" value={view} onChange={setView} options={[{ value: "today", label: "Day" }, { value: "upcoming", label: "Upcoming" }, { value: "late", label: `Late${late.length ? ` (${late.length})` : ""}` }, { value: "all", label: "History" }]} />
          {(view === "today" || view === "all") && (
            <label className="flex items-center gap-1 text-sm text-ink-700">Day <Input type="date" value={day} onChange={(e) => e.target.value && setDay(e.target.value)} className="w-40" aria-label="Day" /></label>
          )}
          {view === "all" && <SelectFilter label="Status" value={status} onChange={setStatus} options={ReservationStatus.values} />}
          {view === "today" && (
            <div className="flex gap-1" role="group" aria-label="Layout">
              <Button size="sm" variant={layout === "list" ? "primary" : "secondary"} onClick={() => setLayout("list")}>List</Button>
              <Button size="sm" variant={layout === "timeline" ? "primary" : "secondary"} onClick={() => setLayout("timeline")}>Timeline</Button>
            </div>
          )}
        </FilterBar>
        <div className="flex flex-wrap gap-2">
          {can("outlet.manage") && <Button onClick={() => setDialog("settings")} aria-label="Booking settings"><Icon name="sliders" /></Button>}
          <Button onClick={list.reload} aria-label="Refresh bookings"><Icon name="refresh" /></Button>
          <Button onClick={() => setDialog("walk-in")}><Icon name="users" /> Walk-in</Button>
          <Button variant="primary" onClick={() => setDialog("new")}><Icon name="plus" /> New reservation</Button>
        </div>
      </div>
      <div className="mb-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label={view === "today" ? "Bookings this day" : "Bookings shown"} value={list.loading && !list.items.length ? "…" : rows.length} />
        <Stat label="Expected covers" value={list.loading && !list.items.length ? "…" : covers} hint="Excludes cancelled / no-show" />
        <Stat label="Late now" value={late.length} tone={late.length ? "bad" : undefined} hint={`After ${meta.data?.graceMins ?? 15} min`} />
      </div>
      {view === "today" && layout === "timeline" ? (
        <Timeline rows={rows} tables={tables.data ?? []} day={bounds} tz={tz} onPick={setPicked} />
      ) : (
        <>
          <DataTable label="Reservations" rows={rows} rowKey={(r) => r.id} loading={list.loading} error={list.error} onRetry={list.reload}
            empty={view === "late" ? "Nobody is late" : view === "upcoming" ? "No bookings coming up" : "No reservations on this day"}
            columns={[
              { key: "at", header: "Time", cell: (r) => <span><span className="font-medium text-ink-900">{view === "today" ? hhmm(r.reservedAt, tz) : formatDateTime(r.reservedAt, tz)}</span>{r.endsAt && <span className="block text-xs text-ink-500">until {hhmm(r.endsAt, tz)}</span>}</span> },
              { key: "g", header: "Guest", cell: (r) => (guestOf(r) ? <span><span className="font-medium text-ink-900">{guestOf(r)}</span>{phoneOf(r) && <span className="block text-xs text-ink-500">{phoneOf(r)}</span>}</span> : <span className="text-ink-500">Unnamed guest</span>) },
              { key: "p", header: "Party", numeric: true, cell: (r) => r.partySize },
              { key: "t", header: "Table", cell: (r) => tableCode(r.tableId) },
              { key: "s", header: "Status", cell: (r) => <span><StatusBadge status={r.status} />{r.late && <span className="ml-1 rounded bg-bad-100 px-1 text-xs font-medium text-bad-700" data-testid={`late-${r.id}`}>Late {r.minutesLate} min</span>}{isOnlineRequest(r) ? <span className="mt-1 block w-fit rounded bg-warn-100 px-1.5 text-xs font-medium text-warn-800" data-testid={`online-request-${r.id}`}>Online request: needs confirming</span> : r.source && <span className="block text-xs text-ink-500">{SOURCE_LABEL[r.source] ?? r.source}</span>}</span> },
              { key: "n", header: "Notes", cell: (r) => <span className="text-ink-500">{r.notes ?? "—"}{r.staffNotes && <span className="block text-xs italic">Staff: {r.staffNotes}</span>}{r.cancelReason && <span className="block text-xs">Cancelled: {r.cancelReason}</span>}</span> },
              { key: "a", header: "", cell: (r) => <ReservationActions r={r} defaultDuration={defaultDuration} onDone={list.reload} /> },
            ]} />
          <Pager {...list} />
        </>
      )}
      {picked && (
        <Dialog open onClose={() => setPicked(null)} title={`${guestOf(picked) ?? "Guest"} · party of ${picked.partySize}`} size="md">
          <p className="mb-3 text-sm text-ink-600">{formatDateTime(picked.reservedAt, tz)}{picked.endsAt ? ` – ${hhmm(picked.endsAt, tz)}` : ""} · table {tableCode(picked.tableId)} · <StatusBadge status={picked.status} />{picked.late ? ` · late ${picked.minutesLate} min` : ""}</p>
          {picked.notes && <p className="mb-2 text-sm">Requests: {picked.notes}</p>}
          <ReservationActions r={picked} defaultDuration={defaultDuration} onDone={() => { setPicked(null); list.reload(); }} />
        </Dialog>
      )}
      {dialog === "new" && <BookingDialog defaultDuration={defaultDuration} onClose={() => setDialog(null)} onDone={() => { setDialog(null); list.reload(); }} />}
      {dialog === "walk-in" && <WalkInDialog defaultDuration={defaultDuration} onClose={() => setDialog(null)} onDone={() => { setDialog(null); list.reload(); tables.reload(); }} />}
      {dialog === "settings" && <SettingsDialog onClose={() => setDialog(null)} onDone={() => { setDialog(null); list.reload(); meta.reload(); }} />}
    </>
  );
}

// ============================================================
// Waitlist
// ============================================================

function AddWaitDialog({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const outletId = useOutletId();
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [partySize, setPartySize] = useState("2");
  const [wait, setWait] = useState("15");
  return (
    <FormDialog open={open} onClose={onClose} title="Add to waitlist" submitLabel="Add"
      onSubmit={() => api("/api/reservations/waitlist", { method: "POST", body: { outletId, customerName: name.trim(), phone: opt(phone), partySize: Number(partySize), estWaitMins: Number(wait) } })}
      onDone={() => { setName(""); setPhone(""); onDone(); }}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Name" name="customerName" required><Input value={name} onChange={(e) => setName(e.target.value)} required maxLength={120} /></Field>
        <Field label="Phone" name="phone"><Input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={16} /></Field>
        <Field label="Party size" name="partySize" required><Input type="number" inputMode="numeric" min={1} step={1} required value={partySize} onChange={(e) => setPartySize(e.target.value)} /></Field>
        <Field label="Quoted wait (min)" name="estWaitMins"><Input type="number" inputMode="numeric" min={0} step={1} value={wait} onChange={(e) => setWait(e.target.value)} /></Field>
      </div>
    </FormDialog>
  );
}

function Waitlist() {
  const { outletId } = useShell();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [telling, setTelling] = useState<string | null>(null);
  const [seating, setSeating] = useState<WaitEntry | null>(null);
  const q = useQuery<WaitEntry[]>(outletId ? "/api/reservations/waitlist" : null, { outletId: outletId ?? undefined });
  const post = (id: string, action: string) => () => api(`/api/reservations/waitlist/${id}/${action}`, { method: "POST", body: {} });
  /** "Your table is ready" by message. When none could be sent the reason is shown as it is: the host tells them in person. */
  async function tell(r: WaitEntry) {
    if (telling) return;
    setTelling(r.id);
    try {
      const res = await api<{ sent: boolean; channel?: string; reason?: string }>(`/api/reservations/waitlist/${r.id}/notify`, { method: "POST", body: {} });
      if (res.sent) toast.show(`${r.customerName} was told by ${res.channel === "WHATSAPP" ? "WhatsApp" : "SMS"}`, "ok");
      else toast.show(res.reason ?? "The message could not be sent. Tell them in person.", "bad");
      q.reload();
    } catch (e) {
      toast.show(describeError(e), "bad");
    } finally {
      setTelling(null);
    }
  }
  return (
    <>
      <div className="mb-3 flex items-center justify-between gap-2">
        <p className="text-sm text-ink-500">Parties waiting now, oldest first.</p>
        <div className="flex gap-2">
          <Button onClick={q.reload} aria-label="Refresh waitlist"><Icon name="refresh" /></Button>
          <Button variant="primary" onClick={() => setOpen(true)}><Icon name="plus" /> Add party</Button>
        </div>
      </div>
      <DataTable label="Waitlist" rows={q.data ?? []} rowKey={(r) => r.id} loading={q.loading} error={q.error} onRetry={q.reload} empty="Nobody is waiting"
        columns={[
          { key: "n", header: "Name", cell: (r) => <span><span className="font-medium text-ink-900">{r.customerName}</span>{r.phone && <span className="block text-xs text-ink-500">{r.phone}</span>}</span> },
          { key: "p", header: "Party", numeric: true, cell: (r) => r.partySize },
          { key: "w", header: "Waiting", numeric: true, cell: (r) => <span className={Date.now() - new Date(r.createdAt).getTime() > r.estWaitMins * 60000 ? "text-bad-500" : ""}>{formatElapsed(r.createdAt)} / {r.estWaitMins}m</span> },
          { key: "s", header: "Status", cell: (r) => <span><StatusBadge status={r.status} />{r.notifiedAt && <span className="mt-0.5 block text-xs text-ink-500" data-testid={`told-${r.id}`}>Told {formatElapsed(r.notifiedAt)} ago{r.notifyCount > 1 ? ` (${r.notifyCount}×)` : ""}</span>}</span> },
          {
            key: "a", header: "", cell: (r) => {
              const next = WAITLIST_TRANSITIONS[r.status] ?? [];
              return (
                <div className="flex flex-wrap justify-end gap-1">
                  {r.status === "WAITING" && r.phone && <Button size="sm" loading={telling === r.id} onClick={() => void tell(r)} aria-label={`Tell ${r.customerName} the table is ready`}>{r.notifiedAt ? "Tell again" : "Table ready"}</Button>}
                  {next.includes("ARRIVED") && <ActionButton size="sm" action={post(r.id, "arrived")} onDone={q.reload} success="Marked arrived">Arrived</ActionButton>}
                  {next.includes("SEATED") && <Button size="sm" variant="primary" onClick={() => setSeating(r)}>Seat</Button>}
                  {next.includes("LEFT") && <ActionButton size="sm" action={post(r.id, "left")} onDone={q.reload} success="Marked left">Left</ActionButton>}
                  {next.includes("CANCELLED") && <ActionButton size="sm" variant="danger" action={post(r.id, "cancel")} confirm={{ title: "Remove from waitlist?", message: `${r.customerName} will be removed.`, danger: true, confirmLabel: "Remove" }} onDone={q.reload} success="Removed">Remove</ActionButton>}
                </div>
              );
            },
          },
        ]} />
      <AddWaitDialog open={open} onClose={() => setOpen(false)} onDone={q.reload} />
      {seating && <TableDialog title={`Seat ${seating.customerName}`} submitLabel="Seat" partySize={seating.partySize} onSubmit={(tableId) => api(`/api/reservations/waitlist/${seating.id}/promote`, { method: "POST", body: { tableId } })} onClose={() => setSeating(null)} onDone={q.reload} />}
    </>
  );
}

export function ReservationsScreen() {
  const [tab, setTab] = useState<"bookings" | "waitlist">("bookings");
  return (
    <>
      <PageHeader title="Reservations" subtitle="Bookings, arrivals, walk-ins and the waitlist at this outlet" />
      <Tabs label="Reservations" value={tab} onChange={setTab} options={[{ value: "bookings", label: "Bookings" }, { value: "waitlist", label: "Waitlist" }]} />
      {tab === "bookings" ? <Bookings /> : <Waitlist />}
    </>
  );
}
