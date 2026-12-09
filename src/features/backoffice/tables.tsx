"use client";

/**
 * Floors & tables at the selected outlet: floor setup, table configuration
 * (code, seats, floor), operational status, QR token rotation, and — where the
 * user may already see them — running orders and today's reservations per table.
 *
 * Mirrors masterData.ts: floors / tables / QR need outlet.manage at the outlet;
 * status changes need outlet.manage or order.modify (a table with an active
 * order cannot be freed — the server refuses). Reads come from the existing
 * tables, floors, orders and reservations APIs; nothing is derived here beyond
 * grouping rows by table.
 */
import Link from "next/link";
import Image from "next/image";
import { useEffect, useMemo, useState } from "react";
import { api } from "@/lib/api/client";
import { useQuery } from "@/lib/hooks/useApi";
import { useShell } from "@/lib/shellContext";
import { formatDateTime, formatElapsed, formatMoney, humanize, isoDay } from "@/lib/format";
import { TableStatus } from "@/constants/enums";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { Badge } from "@/components/ui/Badge";
import { Field, FormDialog, Input, Select } from "@/components/ui/Form";
import { Dialog } from "@/components/ui/Dialog";
import { DataTable } from "@/components/ui/Table";
import { PageHeader, Stat, StatusBadge } from "@/components/ui/Page";
import { FilterBar, SelectFilter, rangeToQuery } from "@/components/ui/Filters";
import { ActionButton } from "@/components/ui/Confirm";
import { QrCode, qrSvgDocument } from "@/components/ui/QrCode";
import { QR_CARD_COLOURS, QR_CARD_DEFAULT_LINE, QR_CARD_SIZES, qrCardSvg, type QrCardColour, type QrCardSize } from "@/lib/qrSvg";
import { whatsAppJoinLink } from "@/domain/receiptTemplate";
import type { DesktopGuestQr } from "@/lib/sync/wire";
import { TABLE_BAND_LABEL, tableActivity, tableBand, type TableBand } from "@/features/backoffice/tableBand";
import { FloorPlanEditor, GRID_STYLE } from "@/features/backoffice/floorPlanEditor";
import { FLOOR_PLAN_COLS, FLOOR_PLAN_ROWS } from "@/domain/floorPlan";

export type FloorRow = { id: string; outletId: string; name: string; sortOrder: number; tableCount: number };
export type TableRow = { id: string; outletId: string; floorId: string | null; code: string; capacity: number; status: string; qrToken: string | null; floor: { name: string } | null; guestUrl?: string | null; planX?: number | null; planY?: number | null; planW?: number; planH?: number; planShape?: string };
const onPlan = (t: TableRow) => t.planX !== null && t.planX !== undefined && t.planY !== null && t.planY !== undefined;
type RunningOrder = { id: string; tableId: string | null; status: string; total: string | number; invoiceNo: string | null; createdAt: string };
type Booking = { id: string; tableId: string | null; partySize: number; reservedAt: string; status: string; customer?: { name: string } | null };

const UPCOMING = new Set(["BOOKED", "CONFIRMED", "ARRIVED", "SEATED"]);

// Floor-plan tiles (Owner spec): green available, amber occupied, red bill printed. Text pairs are contrast-tested.
const BAND_TILE: Record<TableBand, string> = {
  available: "border-ok-500 bg-ok-50",
  occupied: "border-warn-500 bg-warn-50",
  billed: "border-bad-500 bg-bad-50",
  reserved: "border-info-500 bg-info-50",
  cleaning: "border-ink-300 bg-ink-100",
};
const BAND_TEXT: Record<TableBand, string> = {
  available: "text-ok-700",
  occupied: "text-warn-700",
  billed: "text-bad-700",
  reserved: "text-info-700",
  cleaning: "text-ink-700",
};
const BAND_DOT: Record<TableBand, string> = {
  available: "bg-ok-500",
  occupied: "bg-warn-500",
  billed: "bg-bad-500",
  reserved: "bg-info-500",
  cleaning: "bg-ink-400",
};
// Timer chip: the same colour pairs as the KDS wait timers.
const BAND_TIMER: Record<TableBand, string> = {
  available: "bg-ok-500 text-white dark:text-ink-50",
  occupied: "bg-vanilla-400 text-ink-900 dark:bg-warn-500 dark:text-ink-50",
  billed: "bg-bad-500 text-white dark:text-ink-50",
  reserved: "bg-paper text-info-700",
  cleaning: "bg-paper text-ink-700",
};
const LEGEND: TableBand[] = ["available", "occupied", "billed", "reserved", "cleaning"];
const LIVE_REFRESH_MS = 30_000;

function FloorDialog({ floor, outletId, onClose, onDone }: { floor?: FloorRow; outletId: string; onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState(floor?.name ?? "");
  const [sortOrder, setSortOrder] = useState(String(floor?.sortOrder ?? 0));
  const body = { name: name.trim(), sortOrder: Number(sortOrder) };
  return (
    <FormDialog open onClose={onClose} title={floor ? `Edit ${floor.name}` : "New floor"} submitLabel={floor ? "Save" : "Create floor"}
      onSubmit={() => (floor ? api(`/api/master/floors/${floor.id}`, { method: "PATCH", body }) : api("/api/master/floors", { method: "POST", body: { outletId, ...body } }))} onDone={onDone}>
      <Field label="Name" name="name" required hint="e.g. Ground floor, Terrace"><Input value={name} onChange={(e) => setName(e.target.value)} required maxLength={40} /></Field>
      <Field label="Sort order" name="sortOrder"><Input type="number" step="1" min="0" max="999" value={sortOrder} onChange={(e) => setSortOrder(e.target.value)} /></Field>
    </FormDialog>
  );
}

function TableDialog({ table, floors, outletId, onClose, onDone }: { table?: TableRow; floors: Array<{ id: string; name: string }>; outletId: string; onClose: () => void; onDone: () => void }) {
  const [code, setCode] = useState(table?.code ?? "");
  const [capacity, setCapacity] = useState(String(table?.capacity ?? 4));
  const [floorId, setFloorId] = useState(table?.floorId ?? "");
  return (
    <FormDialog open onClose={onClose} title={table ? `Edit table ${table.code}` : "New table"} submitLabel={table ? "Save" : "Create table"}
      description={table ? "Seats cannot drop below an active reservation's party size." : undefined}
      onSubmit={() => (table
        ? api(`/api/master/tables/${table.id}`, { method: "PATCH", body: { code: code.trim(), capacity: Number(capacity), floorId: floorId || null } })
        : api("/api/master/tables", { method: "POST", body: { outletId, code: code.trim(), capacity: Number(capacity), floorId: floorId || undefined } }))} onDone={onDone}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Table code" name="code" required hint="Unique at this outlet, e.g. T12"><Input value={code} onChange={(e) => setCode(e.target.value)} required maxLength={20} /></Field>
        <Field label="Seats" name="capacity" required><Input type="number" step="1" min="1" max="50" required value={capacity} onChange={(e) => setCapacity(e.target.value)} /></Field>
      </div>
      <Field label="Floor" name="floorId">
        <Select value={floorId} onChange={(e) => setFloorId(e.target.value)}>
          <option value="">No floor</option>
          {floors.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
        </Select>
      </Field>
    </FormDialog>
  );
}

function StatusDialog({ table, onClose, onDone }: { table: TableRow; onClose: () => void; onDone: () => void }) {
  const [status, setStatus] = useState(table.status);
  return (
    <FormDialog open onClose={onClose} title={`Table ${table.code} status`} submitLabel="Update status" description="A table with a running order cannot be marked available."
      onSubmit={() => api(`/api/master/tables/${table.id}/status`, { method: "POST", body: { status } })} onDone={onDone}>
      <Field label="Status" name="status" required>
        <Select value={status} onChange={(e) => setStatus(e.target.value)}>{TableStatus.values.map((s) => <option key={s} value={s}>{humanize(s)}</option>)}</Select>
      </Field>
    </FormDialog>
  );
}

/** Where the printed QR sends guests: the server's public address when configured, else this screen's own address. */
export function tableGuestLink(table: Pick<TableRow, "qrToken" | "guestUrl">, origin: string): { url: string; publicAddress: boolean } | null {
  if (!table.qrToken) return null;
  if (table.guestUrl) return { url: table.guestUrl, publicAddress: true };
  return { url: `${origin}/t/${encodeURIComponent(table.qrToken)}`, publicAddress: false };
}

/**
 * On a desktop linked to the cloud, guests order on the hosted restaurant: its code (cloud address + cloud token,
 * by table code) replaces this computer's. null = not linked, the local code applies. `tableCode` null = the
 * restaurant (common) QR.
 */
export function hostedGuestLink(hosted: DesktopGuestQr | undefined, tableCode: string | null): { url: string | null; message: string | null } | null {
  if (!hosted || hosted.mode === "LOCAL") return null;
  if (hosted.mode === "CLOUD_UNAVAILABLE") return { url: null, message: hosted.message };
  const url = tableCode === null ? hosted.commonUrl : (hosted.tables[tableCode] ?? null);
  if (url) return { url, message: null };
  return {
    url: null,
    message: tableCode === null
      ? `The hosted restaurant (${hosted.origin}) has no restaurant QR issued, or this cloud account cannot see it.`
      : `Table ${tableCode} has no QR code at the hosted restaurant (${hosted.origin}). Issue one there for the table with the same code.`,
  };
}

/** Desktop with Cloud Sync served only: the hosted restaurant's codes for this outlet (LOCAL when not linked). */
function useHostedQr(outletId: string) {
  const { desktop, feature } = useShell();
  const linkable = desktop && feature("cloudSync");
  const q = useQuery<DesktopGuestQr>(linkable ? `/api/cloud/qr?outletId=${encodeURIComponent(outletId)}` : null);
  return { data: q.data, waiting: linkable && q.loading };
}

const HOSTED_NOTE = "Guests order on the hosted restaurant, so this code is the hosted one: rotate or disable it on the hosted POS (Floors & tables), then reopen this screen.";

/**
 * "Join us on WhatsApp" table tent (Owner request 2026-11-24): the same chat link as the bill's QR (the WhatsApp number
 * saved in Receipt templates), to print on a card for each table so guests can join before the bill arrives.
 */
function WhatsAppJoinTentCard({ outletId }: { outletId: string }) {
  const { outlet, can } = useShell();
  const templates = useQuery<Array<{ config: { whatsappNumber?: string } }>>(can("settings.receipts") ? "/api/print/templates" : null, { outletId });
  const number = templates.data?.map((t) => t.config.whatsappNumber).find(Boolean) ?? "";
  const name = outlet?.name ?? "us";
  const link = number ? whatsAppJoinLink(number, name) : null;
  if (!can("settings.receipts")) return null;
  return (
    <section aria-label="Join us on WhatsApp" className="mb-4 rounded-xl border border-ink-200 bg-paper p-4 shadow-card">
      <h2 className="text-sm font-semibold text-ink-900">Join us on WhatsApp (table card)</h2>
      <p className="mt-1 text-xs text-ink-600">Print it on a card for each table. Guests who scan it message your WhatsApp asking for offers; add them with Campaigns &gt; Guest messaged us.</p>
      {link ? (
        <div className="mt-3 flex flex-wrap items-start gap-4">
          <QrCode value={link} label={`WhatsApp join QR code for ${name}`} className="h-40 w-40 rounded-md border border-ink-200 bg-white p-1" />
          <div className="space-y-2">
            <p className="text-sm text-ink-700">Opens a chat with {number}.</p>
            <Button onClick={() => downloadQr(qrSvgDocument(link, "Scan for offers on WhatsApp"), "whatsapp-join-qr.svg")}>Download QR (SVG)</Button>
          </div>
        </div>
      ) : (
        <p role="note" className="mt-3 rounded-md border border-ink-200 bg-ink-50 px-3 py-2 text-xs text-ink-700">
          {templates.loading ? "Loading…" : <>Save your WhatsApp number in <Link className="text-brand-700 underline" href="/settings/receipts">Receipt templates</Link> first.</>}
        </p>
      )}
    </section>
  );
}

function downloadQr(svg: string, filename: string) {
  const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Branded QR card (roadmap G-29): the restaurant's name on a coloured band, the code black on white (it scans whatever
 * the colour), the table and an instruction line, at its printed size. A live preview, then a download to print.
 */
export function QrCardDesigner({ url, restaurant, label, filename }: { url: string; restaurant: string; label: string; filename: string }) {
  const [colour, setColour] = useState<QrCardColour>("espresso");
  const [size, setSize] = useState<QrCardSize>("tent");
  const [line, setLine] = useState(QR_CARD_DEFAULT_LINE);
  const svg = useMemo(() => qrCardSvg({ url, restaurant, label, line, colour, size }), [url, restaurant, label, line, colour, size]);
  return (
    <section aria-label="Printed card" className="mt-4 w-full space-y-2 rounded-lg border border-ink-200 p-3">
      <h3 className="text-sm font-semibold text-ink-900">Printed card</h3>
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_9rem]">
        <div className="space-y-2">
          <fieldset>
            <legend className="text-xs text-ink-500">Colour</legend>
            <div className="mt-1 flex flex-wrap gap-2">
              {(Object.keys(QR_CARD_COLOURS) as QrCardColour[]).map((k) => (
                <label key={k} className={`inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-md border px-2 text-xs ${colour === k ? "border-ink-900 font-semibold" : "border-ink-200"}`}>
                  <input type="radio" name="qr-card-colour" value={k} checked={colour === k} onChange={() => setColour(k)} className="sr-only" />
                  <span aria-hidden className="h-4 w-4 rounded-sm" style={{ background: QR_CARD_COLOURS[k].hex }} />
                  {QR_CARD_COLOURS[k].label}
                </label>
              ))}
            </div>
          </fieldset>
          <label className="flex flex-col gap-0.5 text-xs text-ink-500">
            Size
            <select value={size} onChange={(e) => setSize(e.target.value as QrCardSize)} className="h-10 rounded-md border border-ink-300 bg-paper px-2 text-sm text-ink-900">
              {(Object.keys(QR_CARD_SIZES) as QrCardSize[]).map((k) => <option key={k} value={k}>{QR_CARD_SIZES[k].label}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-0.5 text-xs text-ink-500">
            Line under the code
            <input value={line} maxLength={60} onChange={(e) => setLine(e.target.value)} className="h-10 rounded-md border border-ink-300 bg-paper px-2 text-sm text-ink-900" />
          </label>
        </div>
        {/* The card exactly as it will print. */}
        <Image unoptimized src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`} alt={`Preview of the printed card for ${label}`} width={QR_CARD_SIZES[size].w * 2} height={QR_CARD_SIZES[size].h * 2} className="h-auto w-full rounded border border-ink-200 bg-white" />
      </div>
      <Button onClick={() => downloadQr(svg, filename)}>Download card to print (SVG)</Button>
    </section>
  );
}

function QrDialog({ table, onClose, onDone }: { table: TableRow; onClose: () => void; onDone: () => void }) {
  const { outlet } = useShell();
  const hostedQr = useHostedQr(table.outletId);
  const hosted = hostedGuestLink(hostedQr.data, table.code);
  const link = hosted ? (hosted.url ? { url: hosted.url, publicAddress: true } : null) : hostedQr.waiting ? null : tableGuestLink(table, typeof window === "undefined" ? "" : window.location.origin);
  const local = link && !link.publicAddress && /\/\/(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(link.url);
  return (
    <Dialog open onClose={onClose} title={`QR — table ${table.code}`} footer={<Button onClick={onClose}>Close</Button>}>
      {hostedQr.waiting ? <p className="text-sm text-ink-700">Loading the hosted restaurant&apos;s QR code…</p> : link ? (
        <>
          <div className="flex flex-col items-center gap-2">
            <QrCode value={link.url} label={`QR code for table ${table.code}`} className="h-56 w-56 rounded-md border border-ink-200 bg-white p-1" />
            <p className="text-sm font-medium">Table {table.code} · scan to order</p>
          </div>
          <p className="mt-3 text-sm text-ink-700">Guest ordering link (what the QR opens):</p>
          <a href={link.url} target="_blank" rel="noopener" className="mt-1 block break-all text-sm font-medium text-brand-700 hover:underline" aria-label="Guest ordering link">{link.url}</a>
          {!link.publicAddress && (
            <p role="note" className={`mt-2 rounded-md border px-3 py-2 text-xs ${local ? "border-warn-100 bg-warn-50 text-warn-700" : "border-ink-200 bg-ink-50 text-ink-700"}`}>
              {local ? "This is this computer's local address: guests' phones cannot open it. " : ""}Set PUBLIC_BASE_URL on the server to the restaurant&apos;s public web address so printed codes point there.
            </p>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            <Button onClick={() => downloadQr(qrSvgDocument(link.url, `${outlet?.name ?? ""} · Table ${table.code}`.replace(/^ · /, "")), `table-${table.code}-qr.svg`)}>Download QR (SVG)</Button>
          </div>
          <QrCardDesigner url={link.url} restaurant={outlet?.name ?? ""} label={`Table ${table.code}`} filename={`table-${table.code}-card.svg`} />
        </>
      ) : hosted ? <p role="note" className="rounded-md border border-warn-100 bg-warn-50 px-3 py-2 text-sm text-warn-700">{hosted.message}</p>
        : <p className="text-sm text-ink-700">No QR code is issued for this table: guests cannot order from it by QR.</p>}
      {hosted ? <p className="mt-3 text-xs text-ink-600">{HOSTED_NOTE}</p> : !hostedQr.waiting && <div className="mt-4 flex flex-wrap gap-2">
        <ActionButton variant={table.qrToken ? "danger" : "primary"} action={() => api(`/api/master/tables/${table.id}/qr`, { method: "POST" })} success={table.qrToken ? "QR token rotated" : "QR token issued"} onDone={onDone}
          confirm={table.qrToken ? { title: `Rotate the QR for ${table.code}?`, message: "The printed QR stops working immediately; reprint it with the new token.", danger: true, confirmLabel: "Rotate" } : undefined}>
          {table.qrToken ? "Rotate token" : "Issue token"}
        </ActionButton>
        {table.qrToken && (
          <ActionButton variant="secondary" action={() => api(`/api/master/tables/${table.id}/qr/revoke`, { method: "POST" })} success="QR ordering disabled for this table" onDone={onDone}
            confirm={{ title: `Disable QR ordering at ${table.code}?`, message: "The printed QR stops working immediately. Issue a new token to enable it again.", danger: true, confirmLabel: "Disable" }}>
            Disable QR ordering
          </ActionButton>
        )}
      </div>}
    </Dialog>
  );
}

/**
 * The restaurant's common QR: one code for every table (docs/common-qr-ordering.md).
 * Guests who scan it order without choosing a table; staff assign the table from
 * POS → Open orders → QR tables. Table QR codes keep working alongside it.
 */
type CommonQr = { outletId: string; qrToken: string | null; guestUrl: string | null };

function CommonQrCard({ outletId }: { outletId: string }) {
  const { outlet } = useShell();
  const q = useQuery<CommonQr>(`/api/master/outlets/${outletId}/common-qr`);
  const qr = q.data;
  const hostedQr = useHostedQr(outletId);
  const hosted = hostedGuestLink(hostedQr.data, null);
  const link = hosted ? (hosted.url ? { url: hosted.url, publicAddress: true } : null) : qr && !hostedQr.waiting ? tableGuestLink(qr, typeof window === "undefined" ? "" : window.location.origin) : null;
  const name = outlet?.name ?? "Restaurant";
  return (
    <section aria-label="Restaurant QR" className="mb-4 rounded-xl border border-ink-200 bg-paper p-4 shadow-card">
      <h2 className="text-sm font-semibold text-ink-900">Restaurant QR (any table)</h2>
      <p className="mt-1 text-xs text-ink-600">One code for every table. Guests sit anywhere and order without choosing a table; assign their table in POS → Open orders → QR tables. Table QR codes keep working.</p>
      {link ? (
        <div className="mt-3 flex flex-wrap items-start gap-4">
          <QrCode value={link.url} label={`Restaurant QR code for ${name}`} className="h-40 w-40 rounded-md border border-ink-200 bg-white p-1" />
          <div className="min-w-0 flex-1 space-y-2">
            <a href={link.url} target="_blank" rel="noopener" className="block break-all text-sm font-medium text-brand-700 hover:underline" aria-label="Restaurant guest ordering link">{link.url}</a>
            {!link.publicAddress && <p role="note" className="rounded-md border border-ink-200 bg-ink-50 px-3 py-2 text-xs text-ink-700">This code points at the address this screen is open at. Open it at the restaurant&apos;s public web address (or set PUBLIC_BASE_URL) before printing.</p>}
            {hosted && <p className="text-xs text-ink-600">{HOSTED_NOTE}</p>}
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => downloadQr(qrSvgDocument(link.url, `${name} · scan to order`), "restaurant-qr.svg")}>Download QR (SVG)</Button>
              <QrCardDesigner url={link.url} restaurant={name} label="Any table" filename="restaurant-qr-card.svg" />
              {!hosted && <>
              <ActionButton variant="danger" action={() => api(`/api/master/outlets/${outletId}/common-qr`, { method: "POST" })} success="Restaurant QR rotated" onDone={q.reload}
                confirm={{ title: "Rotate the restaurant QR?", message: "Every printed restaurant QR stops working immediately; reprint them all with the new code. Table QR codes are not affected.", danger: true, confirmLabel: "Rotate" }}>
                Rotate
              </ActionButton>
              <ActionButton variant="secondary" action={() => api(`/api/master/outlets/${outletId}/common-qr/revoke`, { method: "POST" })} success="Restaurant QR disabled" onDone={q.reload}
                confirm={{ title: "Disable the restaurant QR?", message: "Printed restaurant QR codes stop working immediately. Issuing it again creates a new code (the old prints never work again). Table QR codes are not affected.", danger: true, confirmLabel: "Disable" }}>
                Disable
              </ActionButton>
              </>}
            </div>
          </div>
        </div>
      ) : hosted ? (
        <p role="note" className="mt-3 rounded-md border border-warn-100 bg-warn-50 px-3 py-2 text-xs text-warn-700">{hosted.message}</p>
      ) : qr && !hostedQr.waiting ? (
        <div className="mt-3">
          <ActionButton variant="primary" action={() => api(`/api/master/outlets/${outletId}/common-qr`, { method: "POST" })} success="Restaurant QR issued" onDone={q.reload}>Issue restaurant QR</ActionButton>
        </div>
      ) : null}
    </section>
  );
}

export function TablesScreen() {
  const { outletId, outlet, can, feature } = useShell();
  // Guest QR ordering is deferred in RESTORA Desktop (lib/edition.ts): no codes, scanner or QR column there.
  const guestQr = feature("guestQr");
  const manage = can("outlet.manage");
  const canStatus = manage || can("order.modify");
  const today = isoDay(new Date(), outlet?.timezone);
  const tables = useQuery<TableRow[]>(outletId ? "/api/master/tables" : null, { outletId: outletId ?? undefined });
  const floors = useQuery<FloorRow[]>(outletId && can("master.view") ? "/api/master/floors" : null, { outletId: outletId ?? undefined });
  const orders = useQuery<{ items: RunningOrder[] }>(outletId && can("order.view") ? "/api/orders" : null, { outletId: outletId ?? undefined, active: "true", take: 200 });
  const bookings = useQuery<{ items: Booking[] }>(outletId && can("reservation.manage") ? "/api/reservations" : null, { outletId: outletId ?? undefined, take: 200, ...rangeToQuery({ from: today, to: today }) });
  const [floorFilter, setFloorFilter] = useState("");
  const [status, setStatus] = useState("");
  const [dialog, setDialog] = useState<null | { kind: "floor"; floor?: FloorRow } | { kind: "table"; table?: TableRow } | { kind: "status" | "qr"; table: TableRow }>(null);
  /** The floor being arranged (roadmap G-26): its id, or "" for the tables without a floor. */
  const [arranging, setArranging] = useState<string | null>(null);
  // Live floor: timers tick and tables / running bills refresh every 30 s while this screen is visible.
  const [now, setNow] = useState(() => Date.now());
  const reloadTables = tables.reload;
  const reloadOrders = orders.reload;
  useEffect(() => {
    const id = window.setInterval(() => {
      setNow(Date.now());
      if (document.visibilityState === "visible") {
        reloadTables();
        reloadOrders();
      }
    }, LIVE_REFRESH_MS);
    return () => window.clearInterval(id);
  }, [reloadTables, reloadOrders]);

  // Floors: the managed list when readable, otherwise the floors the tables name.
  const floorOptions = useMemo(() => {
    if (floors.data) return floors.data.map((f) => ({ id: f.id, name: f.name }));
    const seen = new Map<string, string>();
    for (const t of tables.data ?? []) if (t.floorId && t.floor) seen.set(t.floorId, t.floor.name);
    return [...seen].map(([id, name]) => ({ id, name }));
  }, [floors.data, tables.data]);
  const orderByTable = useMemo(() => {
    const m = new Map<string, RunningOrder[]>();
    for (const o of orders.data?.items ?? []) if (o.tableId) m.set(o.tableId, [...(m.get(o.tableId) ?? []), o]);
    return m;
  }, [orders.data]);
  const bookingsByTable = useMemo(() => {
    const m = new Map<string, Booking[]>();
    for (const b of bookings.data?.items ?? []) if (b.tableId && UPCOMING.has(b.status)) m.set(b.tableId, [...(m.get(b.tableId) ?? []), b]);
    return m;
  }, [bookings.data]);

  const all = tables.data ?? [];
  const rows = all.filter((t) => (floorFilter === "none" ? !t.floorId : !floorFilter || t.floorId === floorFilter)).filter((t) => !status || t.status === status);
  const refresh = () => { tables.reload(); floors.reload(); };
  const tz = outlet?.timezone;
  return (
    <>
      <PageHeader title="Floors & tables" subtitle={`Seating at ${outlet?.name ?? "this outlet"}`}
        actions={(
          <>
            {/* A full page load, not a client navigation: the camera is allowed only by /tables/scan's own Permissions-Policy header. */}
            {guestQr && <a href="/tables/scan" className="inline-flex items-center justify-center gap-2 rounded-md border border-ink-300 bg-paper px-3 py-2 text-sm font-semibold text-ink-900 hover:bg-ink-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500"><Icon name="qr" /> Scan QR</a>}
            {manage && <Button onClick={() => setDialog({ kind: "floor" })}><Icon name="plus" /> New floor</Button>}
            {manage && <Button variant="primary" onClick={() => setDialog({ kind: "table" })}><Icon name="plus" /> New table</Button>}
          </>
        )} />
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Tables" value={tables.data ? all.length : "…"} />
        <Stat label="Seats" value={tables.data ? all.reduce((a, t) => a + t.capacity, 0) : "…"} />
        <Stat label="Available" value={tables.data ? all.filter((t) => t.status === "AVAILABLE").length : "…"} />
        <Stat label="Running orders" value={orders.data ? orders.data.items.filter((o) => o.tableId).length : can("order.view") ? "…" : "—"} hint={can("order.view") ? "Dine-in, not yet settled" : "Needs order access"} />
      </div>

      {floors.data && (
        <section aria-label="Floors" className="mb-4">
          <h2 className="mb-2 text-sm font-semibold text-ink-900">Floors</h2>
          <DataTable label="Floors" rows={floors.data} rowKey={(f) => f.id} empty="No floors yet — tables can exist without one"
            columns={[
              { key: "o", header: "Order", numeric: true, cell: (f) => f.sortOrder },
              { key: "n", header: "Floor", cell: (f) => <span className="font-medium text-ink-900">{f.name}</span> },
              { key: "t", header: "Tables", numeric: true, cell: (f) => f.tableCount },
              { key: "a", header: "", cell: (f) => (manage ? <div className="flex justify-end"><Button size="sm" onClick={() => setDialog({ kind: "floor", floor: f })}>Edit</Button></div> : null) },
            ]} />
        </section>
      )}

      {guestQr && manage && outletId && <CommonQrCard outletId={outletId} />}
      {manage && outletId && <WhatsAppJoinTentCard outletId={outletId} />}

      <FilterBar>
        <SelectFilter label="Floor" value={floorFilter} onChange={setFloorFilter} options={[...floorOptions.map((f) => ({ value: f.id, label: f.name })), { value: "none", label: "No floor" }]} />
        <SelectFilter label="Status" value={status} onChange={setStatus} options={TableStatus.values} />
      </FilterBar>

      {rows.length > 0 && (
        <section aria-label="Floor plan" className="mb-4 space-y-4">
          <ul aria-label="Table colours" className="flex flex-wrap gap-x-4 gap-y-1.5 text-xs font-medium text-ink-700">
            {LEGEND.map((b) => (
              <li key={b} className="inline-flex items-center gap-1.5">
                <span aria-hidden className={`h-2.5 w-2.5 rounded-full ${BAND_DOT[b]}`} />
                {TABLE_BAND_LABEL[b]}
              </li>
            ))}
          </ul>
          {(floorFilter ? floorOptions.filter((f) => f.id === floorFilter) : [...floorOptions, { id: "", name: "No floor" }]).map((floor) => {
            const tiles = rows.filter((t) => (floor.id ? t.floorId === floor.id : !t.floorId));
            if (!tiles.length && floorFilter !== "none") return null;
            if (!tiles.length) return null;
            // Roadmap G-26: the floor as it is laid out, on screens wide enough to read it; phones keep the tiles.
            const planned = tiles.filter(onPlan);
            const unplaced = tiles.filter((t) => !onPlan(t));
            const floorTables = all.filter((t) => (floor.id ? t.floorId === floor.id : !t.floorId));
            if (manage && outletId && arranging === floor.id) {
              return (
                <div key={floor.id || "none"} className="rounded-xl border border-ink-200/70 bg-paper p-4 shadow-card">
                  <h2 className="mb-2 text-sm font-semibold text-ink-900">Arrange {floor.name}</h2>
                  <FloorPlanEditor outletId={outletId} floorId={floor.id || null} floorName={floor.name}
                    tables={floorTables.map((t) => ({ id: t.id, code: t.code, capacity: t.capacity, planX: t.planX ?? null, planY: t.planY ?? null, planW: t.planW ?? 2, planH: t.planH ?? 2, planShape: t.planShape ?? "SQUARE" }))}
                    onCancel={() => setArranging(null)} onSaved={() => { setArranging(null); tables.reload(); }} />
                </div>
              );
            }
            return (
              <div key={floor.id || "none"} className="rounded-xl border border-ink-200/70 bg-paper p-4 shadow-card">
                <div className="mb-3 flex items-baseline justify-between gap-2">
                  <h2 className="text-sm font-semibold text-ink-900">{floor.name}</h2>
                  <span className="flex items-baseline gap-3">
                    <span className="text-xs tabular-nums text-ink-500">{tiles.filter((t) => tableBand(t.status) === "available").length} of {tiles.length} free</span>
                    {manage && <Button size="sm" className="hidden md:inline-flex" onClick={() => setArranging(floor.id)}>{planned.length ? "Arrange tables" : "Lay out this floor"}</Button>}
                  </span>
                </div>
                {planned.length > 0 && (
                  <div className="hidden md:block">
                    <div data-testid="floor-plan" className="relative w-full overflow-hidden rounded-lg bg-paper-warm" style={{ aspectRatio: GRID_STYLE.aspectRatio }}>
                      {planned.map((t) => {
                        const band = tableBand(t.status);
                        const { bill, since } = tableActivity(orderByTable.get(t.id) ?? []);
                        const elapsed = since ? formatElapsed(since, now) : null;
                        const small = (t.planW ?? 2) < 2 || (t.planH ?? 2) < 2;
                        return (
                          <button
                            key={t.id}
                            type="button"
                            data-band={band}
                            data-table={t.code}
                            onClick={() => canStatus && setDialog({ kind: "status", table: t })}
                            aria-label={`Table ${t.code}, ${TABLE_BAND_LABEL[band]}, ${t.capacity} seats${elapsed ? `, seated ${elapsed}, bill ${formatMoney(bill)}` : ""}`}
                            className={`absolute flex flex-col items-center justify-center overflow-hidden border-2 p-1 text-center shadow-card ${t.planShape === "ROUND" ? "rounded-full" : "rounded-lg"} ${BAND_TILE[band]} ${canStatus ? "hover:shadow-raised" : "cursor-default"}`}
                            style={{ left: `${((t.planX ?? 0) / FLOOR_PLAN_COLS) * 100}%`, top: `${((t.planY ?? 0) / FLOOR_PLAN_ROWS) * 100}%`, width: `${((t.planW ?? 2) / FLOOR_PLAN_COLS) * 100}%`, height: `${((t.planH ?? 2) / FLOOR_PLAN_ROWS) * 100}%` }}
                          >
                            <span className="text-base font-extrabold leading-5 text-ink-900">{t.code}</span>
                            {!small && <span className={`text-[10px] font-bold uppercase tracking-wide ${BAND_TEXT[band]}`}>{TABLE_BAND_LABEL[band]}</span>}
                            {!small && elapsed && <span className="text-[10px] font-semibold tabular-nums text-ink-700">{elapsed} · {formatMoney(bill)}</span>}
                          </button>
                        );
                      })}
                    </div>
                    {unplaced.length > 0 && <p className="mt-2 text-xs text-ink-600">Not on the plan yet: {unplaced.map((t) => t.code).join(", ")}{manage ? " (Arrange tables to place them)" : ""}</p>}
                  </div>
                )}
                <ul className={`grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6 ${planned.length > 0 ? "md:hidden" : ""}`}>
                  {tiles.map((t) => {
                    const band = tableBand(t.status);
                    const running = orderByTable.get(t.id) ?? [];
                    const { bill, since } = tableActivity(running);
                    const elapsed = since ? formatElapsed(since, now) : null;
                    // The stage under the colour word ("Preparing", "Bill requested"); never a repeat of it ("Bill printed" / "Billed").
                    const detail = t.status === "BILLED" ? TABLE_BAND_LABEL[band] : humanize(t.status);
                    return (
                      <li key={t.id}>
                        <button
                          type="button"
                          data-band={band}
                          onClick={() => canStatus && setDialog({ kind: "status", table: t })}
                          aria-label={`Table ${t.code}, ${TABLE_BAND_LABEL[band]}${detail !== TABLE_BAND_LABEL[band] ? ` (${detail})` : ""}, ${t.capacity} seats${elapsed ? `, seated ${elapsed}, bill ${formatMoney(bill)}` : ""}`}
                          className={`flex h-full min-h-[7.5rem] w-full flex-col rounded-xl border-2 p-3 text-left shadow-card transition-[box-shadow,transform] ${BAND_TILE[band]} ${canStatus ? "hover:-translate-y-px hover:shadow-raised" : "cursor-default"}`}
                        >
                          <span className="flex w-full items-start justify-between gap-2">
                            <span className="text-xl font-extrabold leading-6 text-ink-900">{t.code}</span>
                            <span className="inline-flex items-center gap-1 text-xs font-medium text-ink-700">
                              <Icon name="users" className="h-3.5 w-3.5" />
                              {t.capacity}
                            </span>
                          </span>
                          <span className={`mt-1 text-[11px] font-bold uppercase tracking-wide ${BAND_TEXT[band]}`}>{TABLE_BAND_LABEL[band]}</span>
                          {detail !== TABLE_BAND_LABEL[band] && <span className="text-xs text-ink-700">{detail}</span>}
                          {elapsed && (
                            <span className="mt-auto flex w-full items-end justify-between gap-2 pt-2">
                              <span className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-bold tabular-nums ${BAND_TIMER[band]}`}>
                                <Icon name="clock" className="h-3.5 w-3.5" />
                                {elapsed}
                              </span>
                              <span className="text-base font-extrabold tabular-nums text-ink-900">{formatMoney(bill)}</span>
                            </span>
                          )}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          })}
        </section>
      )}

      <DataTable label="Tables" rows={rows} rowKey={(t) => t.id} loading={tables.loading} error={tables.error} onRetry={tables.reload}
        empty={floorFilter || status ? "No tables match" : "No tables yet"}
        columns={[
          { key: "c", header: "Table", cell: (t) => <span className="font-medium text-ink-900">{t.code}</span> },
          { key: "f", header: "Floor", cell: (t) => t.floor?.name ?? "—" },
          { key: "s", header: "Seats", numeric: true, cell: (t) => t.capacity },
          { key: "st", header: "Status", cell: (t) => <StatusBadge status={t.status} /> },
          ...(can("order.view") ? [{
            key: "o", header: "Running order", cell: (t: TableRow) => {
              const list = orderByTable.get(t.id) ?? [];
              if (!list.length) return <span className="text-ink-500">—</span>;
              return <span className="flex flex-col gap-0.5">{list.map((o) => <span key={o.id}><StatusBadge status={o.status} /> <span className="tabular-nums">{formatMoney(o.total)}</span></span>)}</span>;
            },
          }] : []),
          ...(can("reservation.manage") ? [{
            key: "r", header: "Today's bookings", cell: (t: TableRow) => {
              const list = bookingsByTable.get(t.id) ?? [];
              if (!list.length) return <span className="text-ink-500">—</span>;
              return <Link href="/reservations" className="flex flex-col gap-0.5 text-brand-600 hover:underline">{list.map((b) => <span key={b.id}>{formatDateTime(b.reservedAt, tz)} · {b.partySize} pax{b.customer?.name ? ` · ${b.customer.name}` : ""}</span>)}</Link>;
            },
          }] : []),
          ...(guestQr ? [{ key: "q", header: "QR", cell: (t: TableRow) => (t.qrToken ? <Badge tone="ok">Issued</Badge> : <span className="text-ink-500">—</span>) }] : []),
          {
            key: "a", header: "", cell: (t) => (
              <div className="flex justify-end gap-1">
                {canStatus && <Button size="sm" onClick={() => setDialog({ kind: "status", table: t })}>Status</Button>}
                {manage && <Button size="sm" onClick={() => setDialog({ kind: "table", table: t })}>Edit</Button>}
                {guestQr && manage && <Button size="sm" onClick={() => setDialog({ kind: "qr", table: t })} aria-label={`QR for ${t.code}`}><Icon name="qr" /></Button>}
              </div>
            ),
          },
        ]} />
      {outletId && dialog?.kind === "floor" && <FloorDialog floor={dialog.floor} outletId={outletId} onClose={() => setDialog(null)} onDone={refresh} />}
      {outletId && dialog?.kind === "table" && <TableDialog table={dialog.table} floors={floorOptions} outletId={outletId} onClose={() => setDialog(null)} onDone={refresh} />}
      {dialog?.kind === "status" && <StatusDialog table={dialog.table} onClose={() => setDialog(null)} onDone={tables.reload} />}
      {dialog?.kind === "qr" && <QrDialog table={all.find((t) => t.id === dialog.table.id) ?? dialog.table} onClose={() => setDialog(null)} onDone={tables.reload} />}
    </>
  );
}
