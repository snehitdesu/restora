"use client";

/**
 * Admin: audit trail, organization profile, outlets and departments. The
 * services decide what is editable (org-wide role for organization settings and
 * structural outlet fields; outlet.manage for names/hours/departments); the UI
 * mirrors those rules only to avoid offering actions that would be refused.
 */
import { useState } from "react";
import { api, ApiError } from "@/lib/api/client";
import { useQuery, usePaged } from "@/lib/hooks/useApi";
import { useShell } from "@/lib/shellContext";
import { formatDate, formatDateTime, humanize, shortRef, humanizeEntity } from "@/lib/format";
import { AuditAction, DepartmentKind } from "@/constants/enums";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { Dialog } from "@/components/ui/Dialog";
import { Field, FormDialog, Input, Select, opt } from "@/components/ui/Form";
import { DataTable, Pager } from "@/components/ui/Table";
import { ActiveBadge, Card, Details, PageHeader, Tabs } from "@/components/ui/Page";
import { ErrorState, LoadingState } from "@/components/ui/States";
import { DateRangeFilter, FilterBar, SearchInput, SelectFilter, rangeToQuery, type DateRange } from "@/components/ui/Filters";
import { ActionButton } from "@/components/ui/Confirm";
import { Badge } from "@/components/ui/Badge";
import { useToast } from "@/components/ui/Toast";
import { tokenRangeProblem } from "@/domain/token";
import { SignInTimingCard } from "@/features/backoffice/signInTiming";
import { OutletChargesDialog } from "@/features/backoffice/outletCharges";

export type AuditRow = { id: string; outletId: string | null; actorId: string | null; actorName: string | null; action: string; entityType: string; entityId: string | null; before: unknown; after: unknown; createdAt: string };
type Org = { id: string; name: string; legalName: string | null; gstin: string | null; currency: string; timezone: string; active: boolean; createdAt: string; canManage: boolean };
type Outlet = { id: string; code: string; name: string; address: string | null; gstin: string | null; phone: string | null; currency: string; timezone: string; openTime: string | null; closeTime: string | null; isTraining?: boolean; active: boolean; kdsEnabled?: boolean; upiVpa?: string | null; fssaiNo?: string | null; tokenPrefix?: string | null; businessDayStartsAt?: string; businessDayChange?: { effectiveFrom: string; startsAt: string; timezone: string } | null; onlineOrderingPaused?: boolean };
type Department = { id: string; outletId: string; name: string; kind: string; active: boolean };

// ============================================================
// Audit log
// ============================================================

function Snapshot({ label, value }: { label: string; value: unknown }) {
  return (
    <div className="min-w-0 flex-1">
      <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-ink-500">{label}</h3>
      <pre className="max-h-72 overflow-auto rounded-md border border-ink-300 bg-ink-100/60 p-2 text-xs text-ink-900">{value === null || value === undefined ? "—" : JSON.stringify(value, null, 2)}</pre>
    </div>
  );
}

export function AuditScreen() {
  const { outletId, outlet, accessScope } = useShell();
  const [scope, setScope] = useState<"outlet" | "all">("outlet");
  const [action, setAction] = useState("");
  const [entityType, setEntityType] = useState("");
  const [range, setRange] = useState<DateRange>({ from: "", to: "" });
  const [open, setOpen] = useState<AuditRow | null>(null);
  const list = usePaged<AuditRow>("/api/audit", { outletId: scope === "outlet" ? outletId ?? undefined : undefined, action: action || undefined, entityType: entityType || undefined, ...rangeToQuery(range) });
  return (
    <>
      <PageHeader title="Audit log" subtitle="Who changed what, with before / after snapshots" />
      <Tabs label="Scope" value={scope} onChange={setScope} options={[{ value: "outlet", label: outlet?.name ?? "This outlet" }, { value: "all", label: accessScope === "organization" ? "Organization (all)" : "All my outlets" }]} />
      <FilterBar>
        <SelectFilter label="Action" value={action} onChange={setAction} options={AuditAction.values} />
        <SearchInput value={entityType} onChange={setEntityType} placeholder="Entity type, e.g. PurchaseOrder" label="Entity type" />
        <DateRangeFilter value={range} onChange={setRange} />
      </FilterBar>
      <DataTable label="Audit log" rows={list.items} rowKey={(r) => r.id} loading={list.loading} error={list.error} onRetry={list.reload} empty="No audit entries match" onRowClick={setOpen}
        columns={[
          { key: "d", header: "When", cell: (r) => formatDateTime(r.createdAt, outlet?.timezone) },
          { key: "u", header: "Who", cell: (r) => r.actorName ?? (r.actorId ? `#${shortRef(r.actorId)}` : "system") },
          { key: "a", header: "Action", cell: (r) => humanize(r.action) },
          { key: "e", header: "Record", cell: (r) => <span>{humanizeEntity(r.entityType)}{r.entityId && <span className="text-ink-500"> #{shortRef(r.entityId)}</span>}</span> },
          { key: "o", header: "Scope", cell: (r) => (r.outletId ? (r.outletId === outletId ? "This outlet" : `Outlet #${shortRef(r.outletId)}`) : "Organization") },
        ]} />
      <Pager {...list} />
      {open && (
        <Dialog open onClose={() => setOpen(null)} title={`${humanize(open.action)} · ${open.entityType}`} size="lg" footer={<Button onClick={() => setOpen(null)}>Close</Button>}>
          <Details cols={3} items={[["When", formatDateTime(open.createdAt, outlet?.timezone)], ["Who", open.actorName ?? "system"], ["Entity id", open.entityId]]} />
          <div className="mt-3 flex flex-col gap-3 sm:flex-row">
            <Snapshot label="Before" value={open.before} />
            <Snapshot label="After" value={open.after} />
          </div>
        </Dialog>
      )}
    </>
  );
}

// ============================================================
// Organization
// ============================================================

export function OrganizationScreen() {
  const org = useQuery<Org>("/api/master/organization");
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState({ name: "", legalName: "", gstin: "", timezone: "" });
  if (org.error) return <><PageHeader title="Organization" /><ErrorState error={org.error} onRetry={org.reload} /></>;
  if (!org.data) return <LoadingState />;
  const o = org.data;
  const start = () => { setDraft({ name: o.name, legalName: o.legalName ?? "", gstin: o.gstin ?? "", timezone: o.timezone }); setEditing(true); };
  return (
    <>
      <PageHeader title="Organization" subtitle="Company profile" actions={o.canManage && <Button onClick={start}><Icon name="edit" /> Edit</Button>} />
      <Card>
        <Details cols={3} items={[["Name", o.name], ["Legal name", o.legalName], ["GSTIN", o.gstin], ["Currency", o.currency], ["Timezone", o.timezone], ["Since", formatDate(o.createdAt)]]} />
      </Card>
      {!o.canManage && <p className="mt-2 text-xs text-ink-500">Organization settings can be changed only from an org-wide role with organization rights.</p>}
      {o.canManage && <SignInTimingCard />}
      <FormDialog open={editing} onClose={() => setEditing(false)} title="Edit organization" description="Currency is fixed once set."
        onSubmit={() => api<Org>("/api/master/organization", { method: "PATCH", body: { name: draft.name.trim(), legalName: draft.legalName.trim() || null, gstin: draft.gstin.trim() || null, timezone: draft.timezone } })} onDone={org.reload}>
        <Field label="Name" name="name" required><Input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} required maxLength={120} /></Field>
        <Field label="Legal name" name="legalName"><Input value={draft.legalName} onChange={(e) => setDraft({ ...draft, legalName: e.target.value })} maxLength={200} /></Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="GSTIN" name="gstin"><Input value={draft.gstin} onChange={(e) => setDraft({ ...draft, gstin: e.target.value.toUpperCase() })} maxLength={15} /></Field>
          <Field label="Timezone" name="timezone" hint="IANA name, e.g. Asia/Kolkata"><Input value={draft.timezone} onChange={(e) => setDraft({ ...draft, timezone: e.target.value })} maxLength={60} /></Field>
        </div>
      </FormDialog>
    </>
  );
}

// ============================================================
// Outlets
// ============================================================

/**
 * The outlet update the dialog sends: only the fields the person changed (a new outlet sends everything), and the
 * structural ones (code, timezone, GSTIN: they change every invoice afterwards) only with outlet.structure, so a
 * Manager saving the phone number never touches them (Stage A5; masterData.updateOutlet is the authority).
 */
export function outletUpdateBody(d: OutletDraft, outlet: Outlet | undefined, mayStructure: boolean): Record<string, string | undefined> {
  // Token prefix: an empty box clears it (sent as ""), unlike the optional fields above.
  const ordinary = { name: d.name.trim(), address: opt(d.address), phone: opt(d.phone), openTime: opt(d.openTime), closeTime: opt(d.closeTime), tokenPrefix: (d.tokenPrefix ?? "").trim().toUpperCase() };
  // The business-day start moves day boundaries (tokens, day close, reports): structural, like the timezone. Compared
  // with the change already scheduled, if any, so re-saving the dialog never re-schedules it.
  // UPI id and FSSAI: an empty box clears them (sent as ""), like the token prefix.
  const structural = { code: d.code.trim(), timezone: d.timezone, gstin: opt(d.gstin), businessDayStartsAt: opt(d.businessDayStartsAt ?? ""), upiVpa: (d.upiVpa ?? "").trim(), fssaiNo: (d.fssaiNo ?? "").trim() };
  const dayStart = outlet ? (outlet.businessDayChange?.startsAt ?? outlet.businessDayStartsAt ?? "00:00") : "00:00";
  const before: Record<string, unknown> = outlet ? { name: outlet.name, address: outlet.address ?? undefined, phone: outlet.phone ?? undefined, openTime: outlet.openTime ?? undefined, closeTime: outlet.closeTime ?? undefined, tokenPrefix: outlet.tokenPrefix ?? "", businessDayStartsAt: dayStart, code: outlet.code, timezone: outlet.timezone, gstin: outlet.gstin ?? undefined, upiVpa: outlet.upiVpa ?? "", fssaiNo: outlet.fssaiNo ?? "" } : {};
  const body: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(ordinary)) if ((!outlet && v !== "") || (outlet && v !== before[k])) body[k] = v;
  if (mayStructure || !outlet) for (const [k, v] of Object.entries(structural)) if ((!outlet && v !== undefined && v !== "") || (outlet && v !== before[k])) body[k] = v;
  return body;
}
type OutletDraft = { code: string; name: string; address: string; phone: string; gstin: string; timezone: string; openTime: string; closeTime: string; tokenPrefix?: string; businessDayStartsAt?: string; upiVpa?: string; fssaiNo?: string };

function OutletDialog({ outlet, onClose, onDone }: { outlet?: Outlet; onClose: () => void; onDone: () => void }) {
  const { can } = useShell();
  const structure = can("outlet.structure");
  const [d, setD] = useState({ code: outlet?.code ?? "", name: outlet?.name ?? "", address: outlet?.address ?? "", phone: outlet?.phone ?? "", gstin: outlet?.gstin ?? "", timezone: outlet?.timezone ?? "Asia/Kolkata", openTime: outlet?.openTime ?? "", closeTime: outlet?.closeTime ?? "", tokenPrefix: outlet?.tokenPrefix ?? "", businessDayStartsAt: outlet?.businessDayChange?.startsAt ?? outlet?.businessDayStartsAt ?? "00:00", upiVpa: outlet?.upiVpa ?? "", fssaiNo: outlet?.fssaiNo ?? "" });
  const set = (k: keyof typeof d) => (e: React.ChangeEvent<HTMLInputElement>) => setD({ ...d, [k]: e.target.value });
  // Kitchen display (services/kitchenDisplay.ts): sent only when changed, like the other fields.
  const [kds, setKds] = useState(outlet?.kdsEnabled ?? true);
  // Training outlet: chosen only when the outlet is created (masterData.createOutlet).
  const [training, setTraining] = useState(false);
  const body: Record<string, unknown> = { ...outletUpdateBody(d, outlet, structure), ...(kds !== (outlet?.kdsEnabled ?? true) ? { kdsEnabled: kds } : {}), ...(!outlet && training ? { isTraining: true } : {}) };
  return (
    <FormDialog open onClose={onClose} title={outlet ? `Edit ${outlet.name}` : "New outlet"} size="lg" submitLabel={outlet ? "Save" : "Create outlet"}
      onSubmit={() => (outlet ? api(`/api/master/outlets/${outlet.id}`, { method: "PATCH", body }) : api("/api/master/outlets", { method: "POST", body }))} onDone={onDone}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Code" name="code" required hint={!structure ? "Changed only by the Owner or an Admin" : undefined}><Input value={d.code} onChange={set("code")} required maxLength={20} disabled={!structure} /></Field>
        <Field label="Name" name="name" required><Input value={d.name} onChange={set("name")} required maxLength={120} /></Field>
        <Field label="Phone" name="phone"><Input type="tel" value={d.phone} onChange={set("phone")} maxLength={20} /></Field>
        <Field label="GSTIN" name="gstin" hint={!structure ? "Changed only by the Owner or an Admin: it is printed on every invoice" : undefined}><Input value={d.gstin} onChange={(e) => setD({ ...d, gstin: e.target.value.toUpperCase() })} maxLength={15} disabled={!structure} /></Field>
        <Field label="Opens" name="openTime"><Input type="time" value={d.openTime} onChange={set("openTime")} /></Field>
        <Field label="Closes" name="closeTime"><Input type="time" value={d.closeTime} onChange={set("closeTime")} /></Field>
        <Field label="Timezone" name="timezone" hint={structure ? "Business days follow this zone" : "Business days follow this zone; changed only by the Owner or an Admin"}><Input value={d.timezone} onChange={set("timezone")} maxLength={60} disabled={!structure} /></Field>
      </div>
      <Field label="Address" name="address"><Input value={d.address} onChange={set("address")} maxLength={500} /></Field>
      <fieldset className="mt-1 grid gap-3 sm:grid-cols-2">
        <legend className="mb-1 text-sm font-semibold text-ink-900">Order tokens</legend>
        <Field label="Token prefix" name="tokenPrefix" hint={`Up to 4 letters, digits or "-". Example: ${(d.tokenPrefix || "").toUpperCase()}17. Leave empty for numbers only. Numbering (daily or a cyclic range) is set with Tokens on the outlet list.`}>
          <Input value={d.tokenPrefix} onChange={(e) => setD({ ...d, tokenPrefix: e.target.value.toUpperCase() })} maxLength={4} pattern="[A-Za-z0-9-]{0,4}" />
        </Field>
      </fieldset>
      <fieldset className="mt-1 grid gap-3 sm:grid-cols-2">
        <legend className="mb-1 text-sm font-semibold text-ink-900">Business day</legend>
        <Field
          label="Business day starts at"
          name="businessDayStartsAt"
          hint={[
            "Tokens, the day close and daily reports all use this day. Orders after midnight and before it count for the day before.",
            outlet?.businessDayChange ? `Scheduled: ${outlet.businessDayChange.startsAt} from ${outlet.businessDayChange.effectiveFrom}.` : "A change applies from the next business day; past days keep their dates.",
            structure ? "" : "Changed only by the Owner or an Admin.",
          ].filter(Boolean).join(" ")}
        >
          <Input type="time" value={d.businessDayStartsAt} onChange={set("businessDayStartsAt")} required disabled={!structure} />
        </Field>
      </fieldset>
      <fieldset className="mt-1 grid gap-3 sm:grid-cols-2">
        <legend className="mb-1 text-sm font-semibold text-ink-900">On the bill</legend>
        <Field label="UPI ID for Scan to pay" name="upiVpa" hint={structure ? "e.g. cafe@okaxis. Prints a UPI QR with the amount on the bill. Payments by QR are still recorded by the cashier." : "Changed only by the Owner or an Admin: guests pay into it"}>
          <Input value={d.upiVpa} onChange={set("upiVpa")} maxLength={100} disabled={!structure} autoComplete="off" />
        </Field>
        <Field label="FSSAI licence number" name="fssaiNo" hint={structure ? "14 digits, printed on every bill" : "Changed only by the Owner or an Admin"}>
          <Input value={d.fssaiNo} onChange={set("fssaiNo")} maxLength={14} inputMode="numeric" pattern="[0-9]{14}" disabled={!structure} />
        </Field>
      </fieldset>
      <fieldset className="mt-1">
        <legend className="mb-1 text-sm font-semibold text-ink-900">Kitchen</legend>
        <label className="flex items-start gap-2 text-sm text-ink-700">
          <input type="checkbox" name="kdsEnabled" checked={kds} onChange={(e) => setKds(e.target.checked)} className="mt-0.5 h-4 w-4 accent-brand-600" />
          <span>
            <span className="font-medium text-ink-900">Kitchen display screen</span>
            <span className="block text-xs text-ink-500">
              {kds
                ? "The kitchen marks tickets ready and served on a screen."
                : "Printed kitchen tickets only: tickets still print, and close by themselves when the bill is paid. Paid orders that are still open close when you save."}
            </span>
          </span>
        </label>
      </fieldset>
      {!outlet && (
        <label className="flex items-start gap-2 rounded-md border border-warn-200 bg-warn-50 p-3 text-sm text-ink-700">
          <input type="checkbox" name="isTraining" checked={training} onChange={(e) => setTraining(e.target.checked)} className="mt-0.5 h-4 w-4 accent-brand-600" />
          <span>
            <span className="font-medium text-ink-900">Training outlet (practice only)</span>
            <span className="block text-xs text-ink-600">Staff practise orders, bills and the kitchen here. Nothing done here reaches your reports, GST exports, stock or loyalty, no guest is messaged, and guests cannot order here. This cannot be changed later.</span>
          </span>
        </label>
      )}
    </FormDialog>
  );
}

export function OutletsScreen() {
  const { can } = useShell();
  const list = useQuery<Outlet[]>("/api/master/outlets");
  const [editing, setEditing] = useState<Outlet | "new" | null>(null);
  const [tokens, setTokens] = useState<Outlet | null>(null);
  const [charges, setCharges] = useState<Outlet | null>(null);
  return (
    <>
      <PageHeader title="Outlets" subtitle="Locations in this organization you can access" actions={can("org.manage") && <Button variant="primary" onClick={() => setEditing("new")}><Icon name="plus" /> New outlet</Button>} />
      <DataTable label="Outlets" rows={list.data ?? []} rowKey={(r) => r.id} loading={list.loading} error={list.error} onRetry={list.reload} empty="No outlets"
        columns={[
          { key: "c", header: "Code", cell: (r) => <span className="font-medium text-ink-900">{r.code}</span> },
          { key: "n", header: "Name", cell: (r) => r.name },
          { key: "t", header: "Timezone", cell: (r) => r.timezone },
          { key: "h", header: "Hours", cell: (r) => (r.openTime && r.closeTime ? `${r.openTime}–${r.closeTime}` : "—") },
          { key: "g", header: "GSTIN", cell: (r) => r.gstin ?? "—" },
          { key: "s", header: "Status", cell: (r) => <span className="flex flex-wrap gap-1"><ActiveBadge active={r.active} />{r.onlineOrderingPaused && <Badge tone="warn">Online ordering paused</Badge>}</span> },
          {
            key: "a", header: "", cell: (r) => (
              <div className="flex justify-end gap-1">
                {can("outlet.manage") && <Button size="sm" onClick={() => setEditing(r)}>Edit</Button>}
                {can("outlet.manage") && <Button size="sm" onClick={() => setTokens(r)}>Tokens</Button>}
                {can("outlet.structure") && <Button size="sm" onClick={() => setCharges(r)}>Charges</Button>}
                {can("outlet.manage") && r.active && (
                  <ActionButton size="sm" variant={r.onlineOrderingPaused ? "success" : "secondary"} action={() => api(`/api/master/outlets/${r.id}`, { method: "PATCH", body: { onlineOrderingPaused: !r.onlineOrderingPaused } })}
                    success={r.onlineOrderingPaused ? "Online ordering resumed" : "Online ordering paused"} onDone={list.reload}>{r.onlineOrderingPaused ? "Resume online ordering" : "Pause online ordering"}</ActionButton>
                )}
                {can("outlet.structure") && (
                  <ActionButton size="sm" variant={r.active ? "danger" : "success"} action={() => api(`/api/master/outlets/${r.id}`, { method: "PATCH", body: { active: !r.active } })}
                    confirm={r.active ? { title: `Deactivate ${r.name}?`, message: "The outlet disappears from outlet pickers; its history is kept.", danger: true, confirmLabel: "Deactivate" } : undefined}
                    success={r.active ? "Outlet deactivated" : "Outlet reactivated"} onDone={list.reload}>{r.active ? "Deactivate" : "Activate"}</ActionButton>
                )}
              </div>
            ),
          },
        ]} />
      {editing && <OutletDialog outlet={editing === "new" ? undefined : editing} onClose={() => setEditing(null)} onDone={list.reload} />}
      {tokens && <TokenSettingsDialog outlet={tokens} onClose={() => setTokens(null)} />}
      {charges && <OutletChargesDialog outlet={charges} onClose={() => setCharges(null)} />}
    </>
  );
}

// ------------------------------------------------------------ customer token numbering (services/orderToken.ts)

export type TokenSettingsView = {
  mode: "DAILY" | "CYCLIC";
  prefix: string | null;
  range: { min: number; max: number } | null;
  next: number | null;
  held: Array<{ number: number; since: string; orders: Array<{ id: string; token: string | null; status: string; createdAt: string }> }>;
  presets: Array<{ min: number; max: number }>;
  defaultRange: { min: number; max: number };
};

/**
 * How an outlet numbers customer tokens. Cyclic (the default, 1–30): a range in a loop; a number is held while its order is live and comes round again only after the loop
 * passes it. Shows the next token and the held ones; a held token can be released by hand (kitchens that never mark
 * tickets served). Daily: 1, 2, 3 … each business day, never reused. The server decides everything; this only asks.
 */
export function TokenSettingsDialog({ outlet, onClose }: { outlet: Pick<Outlet, "id" | "name" | "timezone">; onClose: () => void }) {
  const toast = useToast();
  const q = useQuery<TokenSettingsView>(`/api/master/outlets/${outlet.id}/tokens`);
  const [draft, setDraft] = useState<{ mode: "DAILY" | "CYCLIC"; min: string; max: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shrink, setShrink] = useState<string | null>(null);
  const s = q.data;
  const base = s ? { mode: s.mode, min: String((s.range ?? s.defaultRange).min), max: String((s.range ?? s.defaultRange).max) } : null;
  const d = draft ?? base;
  const problem = d && d.mode === "CYCLIC" ? tokenRangeProblem(Number(d.min), Number(d.max)) : null;
  const changed = Boolean(d && base && (d.mode !== base.mode || (d.mode === "CYCLIC" && (d.min !== base.min || d.max !== base.max || !s?.range))));
  const prefix = s?.prefix ?? "";

  async function save(confirmShrink = false) {
    if (!d || problem) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/master/outlets/${outlet.id}/tokens`, { method: "PATCH", body: d.mode === "CYCLIC" ? { mode: "CYCLIC", min: Number(d.min), max: Number(d.max), ...(confirmShrink ? { confirmShrink: true } : {}) } : { mode: "DAILY" } });
      setShrink(null);
      setDraft(null);
      toast.show(d.mode === "CYCLIC" ? `Tokens now run ${d.min}–${d.max} in a loop` : "Tokens now restart at 1 each business day", "ok");
      q.reload();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && !confirmShrink) setShrink(e.message);
      else setError(e instanceof Error ? e.message : "Could not save");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onClose={onClose} title={`Order tokens · ${outlet.name}`} size="lg"
      footer={<><Button onClick={onClose}>Close</Button><Button variant="primary" onClick={() => void save()} disabled={!changed || Boolean(problem) || busy} loading={busy}>Save</Button></>}>
      {q.error ? <ErrorState error={q.error} onRetry={q.reload} /> : !s || !d ? <LoadingState /> : (
        <div className="flex flex-col gap-4">
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-semibold text-ink-900">Numbering</legend>
            <label className="flex items-start gap-2 text-sm">
              <input type="radio" name="tokenMode" checked={d.mode === "DAILY"} onChange={() => setDraft({ ...d, mode: "DAILY" })} />
              <span><b>Daily</b>: {prefix}1, {prefix}2, {prefix}3 … restarting each business day; a number is never given twice in a day.</span>
            </label>
            <label className="flex items-start gap-2 text-sm">
              <input type="radio" name="tokenMode" checked={d.mode === "CYCLIC"} onChange={() => setDraft({ ...d, mode: "CYCLIC" })} />
              <span><b>Cyclic range</b>: a fixed set of numbers in a loop. A number is in use until its order is served and paid (or cancelled), and is given out again only after the loop comes back round to it.</span>
            </label>
          </fieldset>
          {d.mode === "CYCLIC" && (
            <div className="flex flex-col gap-3">
              <div className="flex flex-wrap gap-2" role="group" aria-label="Common ranges">
                {s.presets.map((p) => (
                  <Button key={`${p.min}-${p.max}`} size="sm" variant={d.min === String(p.min) && d.max === String(p.max) ? "primary" : "secondary"} onClick={() => setDraft({ ...d, min: String(p.min), max: String(p.max) })}>
                    {p.min}–{p.max}
                  </Button>
                ))}
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="First token" name="tokenRangeMin"><Input type="number" inputMode="numeric" min={1} max={998} value={d.min} onChange={(e) => setDraft({ ...d, min: e.target.value })} /></Field>
                <Field label="Last token" name="tokenRangeMax"><Input type="number" inputMode="numeric" min={2} max={999} value={d.max} onChange={(e) => setDraft({ ...d, max: e.target.value })} /></Field>
              </div>
              {problem && <p role="alert" className="text-sm text-bad-700">{problem}</p>}
            </div>
          )}
          <p className="text-xs text-ink-500">Changes apply to the next order sent to the kitchen. Tokens already given out are not changed or reset.</p>
          {error && <p role="alert" className="text-sm text-bad-700">{error}</p>}

          {s.mode === "CYCLIC" && s.range && (
            <section aria-label="Tokens in use" className="flex flex-col gap-2 border-t border-ink-200 pt-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm">
                  Range <b>{s.range.min}–{s.range.max}</b> · next token <b>{s.next != null ? `${prefix}${s.next}` : "none free"}</b> · <b>{s.held.length}</b> in use
                </p>
                {s.held.some((h) => h.orders.some((o) => ["PAID", "CANCELLED", "REFUNDED"].includes(o.status))) && (
                  <ActionButton size="sm" action={() => api(`/api/master/outlets/${outlet.id}/tokens/release-settled`, { method: "POST" })}
                    confirm={{ title: "Release tokens of settled orders?", message: "Paid, cancelled and refunded orders give their tokens back. Use this when the kitchen does not mark tickets served.", confirmLabel: "Release" }}
                    success="Tokens of settled orders released" onDone={q.reload}>Release tokens of settled orders</ActionButton>
                )}
              </div>
              {s.held.length === 0 ? <p className="text-sm text-ink-500">No token is in use.</p> : (
                <ul className="flex flex-col divide-y divide-ink-200 rounded-md border border-ink-200">
                  {s.held.map((h) => (
                    <li key={h.number} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                      <span className="font-semibold tabular-nums">{prefix}{h.number}{(h.number < s.range!.min || h.number > s.range!.max) && <Badge tone="warn" className="ml-2">outside range</Badge>}</span>
                      <span className="flex flex-wrap items-center gap-2">
                        {h.orders.map((o) => (
                          <span key={o.id} className="flex items-center gap-2">
                            <span className="text-ink-500">#{shortRef(o.id)} · {humanize(o.status)} · since {formatDateTime(o.createdAt, outlet.timezone)}</span>
                            <ActionButton size="sm" action={() => api(`/api/orders/${o.id}/token/release`, { method: "POST", body: {} })}
                              confirm={{ title: `Release token ${prefix}${h.number}?`, message: "The order keeps its token on receipts; the number can be given to a new order when the loop reaches it.", confirmLabel: "Release" }}
                              success={`Token ${prefix}${h.number} released`} onDone={q.reload}>Release</ActionButton>
                          </span>
                        ))}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}
        </div>
      )}
      {shrink && (
        <Dialog open onClose={() => setShrink(null)} title="Some tokens in use are outside the new range" size="sm"
          footer={<><Button onClick={() => setShrink(null)}>Keep the current range</Button><Button variant="danger" loading={busy} onClick={() => void save(true)}>Apply anyway</Button></>}>
          <p className="text-sm">{shrink}</p>
        </Dialog>
      )}
    </Dialog>
  );
}

// ============================================================
// Departments
// ============================================================

function DepartmentDialog({ dept, onClose, onDone }: { dept?: Department; onClose: () => void; onDone: () => void }) {
  const { outletId } = useShell();
  const [name, setName] = useState(dept?.name ?? "");
  const [kind, setKind] = useState(dept?.kind ?? "KITCHEN");
  return (
    <FormDialog open onClose={onClose} title={dept ? `Edit ${dept.name}` : "New department"} submitLabel={dept ? "Save" : "Create"}
      onSubmit={() => (dept ? api(`/api/master/departments/${dept.id}`, { method: "PATCH", body: { name: name.trim(), kind } }) : api("/api/master/departments", { method: "POST", body: { outletId, name: name.trim(), kind } }))} onDone={onDone}>
      <Field label="Name" name="name" required><Input value={name} onChange={(e) => setName(e.target.value)} required maxLength={60} /></Field>
      <Field label="Kind" name="kind"><Select value={kind} onChange={(e) => setKind(e.target.value)}>{DepartmentKind.values.map((k) => <option key={k} value={k}>{humanize(k)}</option>)}</Select></Field>
    </FormDialog>
  );
}

export function DepartmentsScreen() {
  const { can, outletId, outlet } = useShell();
  const list = useQuery<Department[]>(outletId ? "/api/master/departments" : null, { outletId: outletId ?? undefined });
  const [editing, setEditing] = useState<Department | "new" | null>(null);
  const manage = can("outlet.manage");
  return (
    <>
      <PageHeader title="Departments" subtitle={`Store, kitchen, bar… at ${outlet?.name ?? "this outlet"} (used by issues, counts and wastage)`} actions={manage && <Button variant="primary" onClick={() => setEditing("new")}><Icon name="plus" /> New department</Button>} />
      <DataTable label="Departments" rows={list.data ?? []} rowKey={(r) => r.id} loading={list.loading} error={list.error} onRetry={list.reload} empty="No departments yet"
        columns={[
          { key: "n", header: "Name", cell: (r) => <span className="font-medium text-ink-900">{r.name}</span> },
          { key: "k", header: "Kind", cell: (r) => humanize(r.kind) },
          { key: "s", header: "Status", cell: (r) => <ActiveBadge active={r.active} /> },
          {
            key: "a", header: "", cell: (r) =>
              manage ? (
                <div className="flex justify-end gap-1">
                  <Button size="sm" onClick={() => setEditing(r)}>Edit</Button>
                  <ActionButton size="sm" variant={r.active ? "danger" : "success"} action={() => api(`/api/master/departments/${r.id}`, { method: "PATCH", body: { active: !r.active } })} success={r.active ? "Department deactivated" : "Department reactivated"} onDone={list.reload}>{r.active ? "Deactivate" : "Activate"}</ActionButton>
                </div>
              ) : null,
          },
        ]} />
      {editing && <DepartmentDialog dept={editing === "new" ? undefined : editing} onClose={() => setEditing(null)} onDone={list.reload} />}
    </>
  );
}
