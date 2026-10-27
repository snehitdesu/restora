"use client";

/**
 * Requests for quotation (Purchasing › Quotations). A request lists what the outlet wants priced; it is printed or exported
 * and handed to the invited suppliers by a person (nothing is sent from here, and that is recorded by hand: "Shared"); their
 * quotations are typed in; the comparison shows every offer on landed cost per base unit (the cheapest awardable one is
 * marked, nobody is chosen automatically); an approver awards each line (part quantities allowed); the awards become one
 * DRAFT purchase order per supplier, approved and received like any other.
 */
import Link from "next/link";
import { useMemo, useState } from "react";
import { api, apiDownload, describeError } from "@/lib/api/client";
import { useQuery, usePaged } from "@/lib/hooks/useApi";
import { useShell, useOutletId } from "@/lib/shellContext";
import { createKeyedSubmitter } from "@/lib/idempotency";
import { formatDate, formatDateTime, formatMoney, formatQty, humanize } from "@/lib/format";
import { RfqShareVia, RfqStatus } from "@/constants/enums";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { Checkbox, Field, FormDialog, Input, Select, Textarea, opt } from "@/components/ui/Form";
import { DataTable, Pager } from "@/components/ui/Table";
import { Card, PageHeader, StatusBadge, Tabs } from "@/components/ui/Page";
import { FilterBar, SelectFilter } from "@/components/ui/Filters";
import { LoadingState, ErrorState } from "@/components/ui/States";
import { ActionButton } from "@/components/ui/Confirm";
import { useToast } from "@/components/ui/Toast";
import { ProcureNav } from "@/features/backoffice/procurement";
import { useMaterials, useUnits, useVendors } from "@/features/backoffice/lookups";

type RfqRow = { id: string; number: string; title: string | null; status: string; source: string; quoteDeadline: string | null; createdAt: string; _count: { lines: number; suppliers: number; quotes: number } };
type Line = { id: string; materialId: string; materialName: string; sku: string; qty: string; unit: string; baseQty: string; baseUnit: string; specification: string | null; unitId: string | null };
type Supplier = { id: string; vendorId: string; vendorName: string; vendorStatus: string; status: string; sharedAt: string | null; sharedVia: string | null; declinedReason: string | null; phone: string | null; email: string | null };
type QuoteLine = { id: string; rfqLineId: string; qty: string; unitId: string | null; unit: string; unitPrice: string; taxPct: string; discountPct: string };
type Quote = { id: string; vendorId: string; vendorName: string; reference: string | null; validUntil: string | null; leadTimeDays: number | null; freight: string; discount: string; revision: number; lines: QuoteLine[] };
type Award = { id: string; rfqLineId: string; vendorId: string; qty: string; baseQty: string; rate: string; poId: string | null; reason: string | null; expiredOverride: boolean; overRequested: boolean };
export type RfqDetailData = {
  id: string; number: string; title: string | null; status: string; source: string; outletId: string; quoteDeadline: string | null; expectedDelivery: string | null; deliveryTerms: string | null;
  requirements: string | null; notes: string | null; cancelReason: string | null; updatedAt: string; issuedAt: string | null; awardedAt: string | null; closedAt: string | null;
  indent: { id: string; number: string; status: string } | null;
  lines: Line[]; suppliers: Supplier[]; quotes: Quote[]; awards: Award[]; purchaseOrders: Array<{ id: string; number: string; status: string; vendorId: string; total: string }>;
};
type Offer = { quoteLineId: string; vendorId: string; vendorName: string; vendorStatus: string; qty: number; unit: string; baseQty: number; unitPrice: number; baseRate: number; discountPct: number; taxPct: number; net: number; tax: number; freightShare: number; discountShare: number; landedCost: number; landedPerBaseUnit: number; leadTimeDays: number | null; validUntil: string | null; expired: boolean; coversRequired: boolean; lowestLanded: boolean; awardable: boolean; notAwardableBecause: string | null };
type Comparison = { rfq: { id: string; status: string; updatedAt: string }; lines: Array<{ rfqLineId: string; materialName: string; required: number; unit: string; requiredBase: number; baseUnit: string; specification: string | null; offers: Offer[]; awardedBase: number }> };

const STATUS_TONE: Record<string, "neutral" | "info" | "warn" | "ok" | "bad"> = { DRAFT: "neutral", ISSUED: "info", QUOTING: "warn", AWARDED: "ok", CLOSED: "ok", CANCELLED: "bad" };

// ============================================================
// List + create
// ============================================================

type DraftLine = { materialId: string; qty: string; unitId: string; specification: string };

function NewRfqDialog({ onClose, onDone }: { onClose: () => void; onDone: (id: string) => void }) {
  const outletId = useOutletId();
  const materials = useMaterials();
  const vendors = useVendors();
  const units = useUnits();
  const [submitKeyed] = useState(() => createKeyedSubmitter("rfq"));
  const [title, setTitle] = useState("");
  const [deadline, setDeadline] = useState("");
  const [delivery, setDelivery] = useState("");
  const [terms, setTerms] = useState("");
  const [requirements, setRequirements] = useState("");
  const [lines, setLines] = useState<DraftLine[]>([{ materialId: "", qty: "", unitId: "", specification: "" }]);
  const [picked, setPicked] = useState<string[]>([]);
  const active = (vendors.items ?? []).filter((v) => v.status === "ACTIVE");
  const setLine = (i: number, patch: Partial<DraftLine>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const body = {
    outletId, title: opt(title), quoteDeadline: deadline ? new Date(deadline).toISOString() : undefined, expectedDelivery: delivery ? new Date(delivery).toISOString() : undefined,
    deliveryTerms: opt(terms), requirements: opt(requirements), vendorIds: picked,
    lines: lines.filter((l) => l.materialId).map((l) => ({ materialId: l.materialId, qty: Number(l.qty), unitId: l.unitId || undefined, specification: opt(l.specification) })),
  };
  return (
    <FormDialog open onClose={onClose} title="New request for quotation" size="lg" submitLabel="Save draft"
      description="Nothing is sent: once issued, print or export it and hand it to each supplier, then record that it was shared."
      onSubmit={() => submitKeyed(body, (k) => api<{ rfq: { id: string } }>("/api/procurement/rfqs", { method: "POST", body, idempotencyKey: k }))} onDone={(r) => onDone(r.rfq.id)}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Title" name="title"><Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={160} /></Field>
        <Field label="Quotes by" name="quoteDeadline"><Input type="datetime-local" value={deadline} onChange={(e) => setDeadline(e.target.value)} /></Field>
        <Field label="Delivery needed by" name="expectedDelivery"><Input type="date" value={delivery} onChange={(e) => setDelivery(e.target.value)} /></Field>
        <Field label="Delivery terms" name="deliveryTerms"><Input value={terms} onChange={(e) => setTerms(e.target.value)} maxLength={1000} placeholder="Door delivery, morning" /></Field>
      </div>
      <Field label="Quality / specification" name="requirements"><Textarea value={requirements} onChange={(e) => setRequirements(e.target.value)} maxLength={2000} /></Field>
      <fieldset className="space-y-2" aria-label="Items">
        <legend className="text-sm font-semibold text-ink-800">Items</legend>
        {lines.map((l, i) => (
          <div key={i} className="grid gap-2 sm:grid-cols-[2fr_1fr_1fr_2fr_auto]">
            <Select aria-label={`Item ${i + 1}`} value={l.materialId} onChange={(e) => setLine(i, { materialId: e.target.value })} required={i === 0}>
              <option value="">Material…</option>
              {(materials.items ?? []).filter((m) => m.active).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </Select>
            <Input aria-label={`Quantity ${i + 1}`} type="number" inputMode="decimal" min="0" step="0.0001" value={l.qty} onChange={(e) => setLine(i, { qty: e.target.value })} required={!!l.materialId} />
            <Select aria-label={`Unit ${i + 1}`} value={l.unitId} onChange={(e) => setLine(i, { unitId: e.target.value })}>
              <option value="">Base unit</option>
              {(units.data ?? []).map((u) => <option key={u.id} value={u.id}>{u.code}</option>)}
            </Select>
            <Input aria-label={`Specification ${i + 1}`} placeholder="Specification" value={l.specification} onChange={(e) => setLine(i, { specification: e.target.value })} maxLength={500} />
            <Button size="sm" variant="ghost" aria-label={`Remove item ${i + 1}`} onClick={() => setLines((ls) => (ls.length > 1 ? ls.filter((_, j) => j !== i) : ls))}><Icon name="x" /></Button>
          </div>
        ))}
        <Button size="sm" onClick={() => setLines((ls) => [...ls, { materialId: "", qty: "", unitId: "", specification: "" }])}><Icon name="plus" /> Add item</Button>
      </fieldset>
      <fieldset aria-label="Suppliers to ask">
        <legend className="mb-1 text-sm font-semibold text-ink-800">Suppliers to ask (approved only)</legend>
        <div className="grid max-h-40 gap-1 overflow-y-auto sm:grid-cols-2">
          {active.map((v) => <Checkbox key={v.id} label={v.name} checked={picked.includes(v.id)} onChange={(c) => setPicked((p) => (c ? [...p, v.id] : p.filter((x) => x !== v.id)))} />)}
          {!active.length && <p className="text-sm text-ink-500">No approved suppliers yet.</p>}
        </div>
      </fieldset>
    </FormDialog>
  );
}

export function RfqList() {
  const { can } = useShell();
  const outletId = useOutletId();
  const [status, setStatus] = useState("");
  const [open, setOpen] = useState(false);
  const list = usePaged<RfqRow>(outletId ? "/api/procurement/rfqs" : null, { outletId: outletId ?? undefined, status: status || undefined });
  return (
    <>
      <PageHeader title="Requests for quotation" subtitle="Ask approved suppliers to price what you need, compare, award each item, raise purchase orders"
        actions={can("purchase.create") ? <Button variant="primary" onClick={() => setOpen(true)}><Icon name="plus" /> New request</Button> : undefined} />
      <ProcureNav />
      <FilterBar><SelectFilter label="Status" value={status} onChange={setStatus} options={RfqStatus.values} /></FilterBar>
      <DataTable label="Requests for quotation" rows={list.items} rowKey={(r) => r.id} loading={list.loading} error={list.error} onRetry={list.reload} empty="No requests yet. Start one here, from an approved purchase request, or from the reorder screen."
        columns={[
          { key: "n", header: "Request", cell: (r) => <Link href={`/procurement/rfqs/${r.id}`} className="font-medium text-brand-600 hover:underline">{r.number}</Link> },
          { key: "t", header: "Title", cell: (r) => r.title ?? <span className="text-ink-500">—</span> },
          { key: "s", header: "Status", cell: (r) => <Badge tone={STATUS_TONE[r.status] ?? "neutral"}>{humanize(r.status)}</Badge> },
          { key: "c", header: "Items · suppliers · quotes", numeric: true, cell: (r) => `${r._count.lines} · ${r._count.suppliers} · ${r._count.quotes}` },
          { key: "d", header: "Quotes by", cell: (r) => (r.quoteDeadline ? formatDateTime(r.quoteDeadline) : "—") },
          { key: "f", header: "From", cell: (r) => humanize(r.source) },
        ]} />
      <Pager {...list} />
      {open && <NewRfqDialog onClose={() => setOpen(false)} onDone={(id) => { setOpen(false); window.location.assign(`/procurement/rfqs/${id}`); }} />}
    </>
  );
}

// ============================================================
// Detail
// ============================================================

function QuoteDialog({ rfq, vendorId, onClose, onDone }: { rfq: RfqDetailData; vendorId: string; onClose: () => void; onDone: () => void }) {
  const units = useUnits();
  const existing = rfq.quotes.find((q) => q.vendorId === vendorId);
  const [submitKeyed] = useState(() => createKeyedSubmitter("rfq-quote"));
  const [reference, setReference] = useState(existing?.reference ?? "");
  const [validUntil, setValidUntil] = useState(existing?.validUntil ? existing.validUntil.slice(0, 10) : "");
  const [lead, setLead] = useState(existing?.leadTimeDays != null ? String(existing.leadTimeDays) : "");
  const [freight, setFreight] = useState(existing ? String(Number(existing.freight)) : "0");
  const [discount, setDiscount] = useState(existing ? String(Number(existing.discount)) : "0");
  const [rows, setRows] = useState(() => Object.fromEntries(rfq.lines.map((l) => {
    const ql = existing?.lines.find((x) => x.rfqLineId === l.id);
    return [l.id, { quoted: !!ql || !existing, qty: ql ? String(Number(ql.qty)) : String(Number(l.qty)), unitId: ql ? ql.unitId ?? "" : l.unitId ?? "", price: ql ? String(Number(ql.unitPrice)) : "", taxPct: ql ? String(Number(ql.taxPct)) : "5", discountPct: ql ? String(Number(ql.discountPct)) : "0" }];
  })));
  const set = (id: string, patch: Partial<(typeof rows)[string]>) => setRows((r) => ({ ...r, [id]: { ...r[id], ...patch } }));
  const vendorName = rfq.suppliers.find((s) => s.vendorId === vendorId)?.vendorName ?? "Supplier";
  const body = {
    vendorId, reference: opt(reference), validUntil: validUntil ? new Date(`${validUntil}T23:59:59`).toISOString() : undefined, leadTimeDays: lead === "" ? undefined : Number(lead),
    freight: Number(freight || 0), discount: Number(discount || 0),
    lines: rfq.lines.filter((l) => rows[l.id]?.quoted).map((l) => ({ rfqLineId: l.id, qty: Number(rows[l.id].qty), unitId: rows[l.id].unitId || undefined, unitPrice: Number(rows[l.id].price), taxPct: Number(rows[l.id].taxPct || 0), discountPct: Number(rows[l.id].discountPct || 0) })),
  };
  return (
    <FormDialog open onClose={onClose} title={`${existing ? "Revise" : "Record"} quotation — ${vendorName}`} size="lg" submitLabel="Save quotation"
      description="Enter prices as the supplier quoted them, in their unit. Untick items they did not quote."
      onSubmit={() => submitKeyed(body, (k) => api(`/api/procurement/rfqs/${rfq.id}/quotes`, { method: "POST", body, idempotencyKey: k }))} onDone={onDone}>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Their reference" name="reference"><Input value={reference} onChange={(e) => setReference(e.target.value)} maxLength={80} /></Field>
        <Field label="Valid until" name="validUntil"><Input type="date" value={validUntil} onChange={(e) => setValidUntil(e.target.value)} /></Field>
        <Field label="Delivery in (days)" name="leadTimeDays"><Input type="number" min="0" max="365" step="1" value={lead} onChange={(e) => setLead(e.target.value)} /></Field>
        <Field label="Freight (₹)" name="freight"><Input type="number" min="0" step="0.01" value={freight} onChange={(e) => setFreight(e.target.value)} /></Field>
        <Field label="Discount on the quote (₹)" name="discount"><Input type="number" min="0" step="0.01" value={discount} onChange={(e) => setDiscount(e.target.value)} /></Field>
      </div>
      <table className="w-full text-sm" aria-label="Quoted items">
        <thead><tr className="text-left text-xs text-ink-500"><th>Item</th><th>Qty</th><th>Unit</th><th>Price / unit</th><th>Tax %</th><th>Disc %</th></tr></thead>
        <tbody>
          {rfq.lines.map((l) => (
            <tr key={l.id}>
              <td className="py-1 pr-2"><Checkbox label={`${l.materialName} (${formatQty(Number(l.qty))} ${l.unit})`} checked={rows[l.id].quoted} onChange={(c) => set(l.id, { quoted: c })} /></td>
              <td className="pr-1"><Input aria-label={`Quoted quantity ${l.materialName}`} type="number" min="0" step="0.0001" value={rows[l.id].qty} onChange={(e) => set(l.id, { qty: e.target.value })} disabled={!rows[l.id].quoted} /></td>
              <td className="pr-1"><Select aria-label={`Quoted unit ${l.materialName}`} value={rows[l.id].unitId} onChange={(e) => set(l.id, { unitId: e.target.value })} disabled={!rows[l.id].quoted}><option value="">{l.baseUnit}</option>{(units.data ?? []).map((u) => <option key={u.id} value={u.id}>{u.code}</option>)}</Select></td>
              <td className="pr-1"><Input aria-label={`Price ${l.materialName}`} type="number" min="0" step="0.000001" value={rows[l.id].price} onChange={(e) => set(l.id, { price: e.target.value })} disabled={!rows[l.id].quoted} required={rows[l.id].quoted} /></td>
              <td className="pr-1"><Input aria-label={`Tax ${l.materialName}`} type="number" min="0" max="100" step="0.01" value={rows[l.id].taxPct} onChange={(e) => set(l.id, { taxPct: e.target.value })} disabled={!rows[l.id].quoted} /></td>
              <td><Input aria-label={`Discount ${l.materialName}`} type="number" min="0" max="100" step="0.01" value={rows[l.id].discountPct} onChange={(e) => set(l.id, { discountPct: e.target.value })} disabled={!rows[l.id].quoted} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </FormDialog>
  );
}

function ShareDialog({ rfq, vendorId, onClose, onDone }: { rfq: RfqDetailData; vendorId: string; onClose: () => void; onDone: () => void }) {
  const [via, setVia] = useState<string>("PRINTED_HANDED");
  const [note, setNote] = useState("");
  const s = rfq.suppliers.find((x) => x.vendorId === vendorId)!;
  return (
    <FormDialog open onClose={onClose} title={`Record sharing — ${s.vendorName}`} submitLabel="Record"
      description="Record how this request actually reached the supplier. RESTORA does not send it."
      onSubmit={() => api(`/api/procurement/rfqs/${rfq.id}/suppliers/${vendorId}/shared`, { method: "POST", body: { via, note: opt(note) } })} onDone={onDone}>
      <Field label="How" name="via"><Select value={via} onChange={(e) => setVia(e.target.value)}>{RfqShareVia.values.map((v) => <option key={v} value={v}>{humanize(v)}</option>)}</Select></Field>
      <Field label="Note" name="note"><Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} /></Field>
    </FormDialog>
  );
}

function InviteDialog({ rfq, onClose, onDone }: { rfq: RfqDetailData; onClose: () => void; onDone: () => void }) {
  const vendors = useVendors();
  const [picked, setPicked] = useState<string[]>([]);
  const already = new Set(rfq.suppliers.map((s) => s.vendorId));
  const options = (vendors.items ?? []).filter((v) => v.status === "ACTIVE" && !already.has(v.id));
  return (
    <FormDialog open onClose={onClose} title="Ask more suppliers" submitLabel="Add" onSubmit={() => api(`/api/procurement/rfqs/${rfq.id}/invite`, { method: "POST", body: { vendorIds: picked } })} onDone={onDone}>
      <div className="grid max-h-60 gap-1 overflow-y-auto sm:grid-cols-2">
        {options.map((v) => <Checkbox key={v.id} label={v.name} checked={picked.includes(v.id)} onChange={(c) => setPicked((p) => (c ? [...p, v.id] : p.filter((x) => x !== v.id)))} />)}
        {!options.length && <p className="text-sm text-ink-500">Every approved supplier is already on this request.</p>}
      </div>
    </FormDialog>
  );
}

/** Line-by-line offers; an approver ticks what to award and how much. */
function ComparePanel({ rfq, mayAward, onAwarded }: { rfq: RfqDetailData; mayAward: boolean; onAwarded: () => void }) {
  const toast = useToast();
  const q = useQuery<Comparison>(`/api/procurement/rfqs/${rfq.id}/compare`);
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [reason, setReason] = useState("");
  const [allowExpired, setAllowExpired] = useState(false);
  const [allowOver, setAllowOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const canAward = mayAward && rfq.status === "QUOTING";
  const award = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await api(`/api/procurement/rfqs/${rfq.id}/award`, { method: "POST", body: { awards: Object.entries(picked).map(([quoteLineId, qty]) => ({ quoteLineId, qty: qty === "" ? undefined : Number(qty) })), allowExpired, allowOverRequest: allowOver, reason: opt(reason), expectedUpdatedAt: rfq.updatedAt } });
      toast.show("Awarded", "ok");
      onAwarded();
    } catch (e) {
      toast.show(describeError(e), "bad");
    } finally {
      setBusy(false);
    }
  };
  if (q.loading && !q.data) return <LoadingState />;
  if (q.error) return <ErrorState error={q.error} onRetry={q.reload} />;
  const awards = new Map(rfq.awards.map((a) => [`${a.rfqLineId}:${a.vendorId}`, a]));
  return (
    <div className="space-y-4">
      <p className="text-sm text-ink-600">Landed cost = price after the line discount, plus tax, plus the quotation&apos;s freight less its discount shared by value. The cheapest offer that can be awarded is marked; the decision is yours.</p>
      {q.data!.lines.map((line) => (
        <Card key={line.rfqLineId} title={<span>{line.materialName} · {formatQty(line.required)} {line.unit}{line.unit !== line.baseUnit ? ` (${formatQty(line.requiredBase)} ${line.baseUnit})` : ""}{line.awardedBase > 0 && <Badge tone="ok" className="ml-2">{formatQty(line.awardedBase)} {line.baseUnit} awarded</Badge>}</span>}>
          {line.specification && <p className="mb-2 text-xs text-ink-500">{line.specification}</p>}
          <DataTable label={`Offers for ${line.materialName}`} rows={line.offers} rowKey={(o) => o.quoteLineId} empty="No supplier quoted this item"
            columns={[
              ...(canAward ? [{ key: "x", header: <span className="sr-only">Award</span>, cell: (o: Offer) => <input type="checkbox" aria-label={`Award ${line.materialName} to ${o.vendorName}`} disabled={!o.awardable && !(o.expired && allowExpired)} checked={o.quoteLineId in picked} onChange={(e) => setPicked((p) => { const n = { ...p }; if (e.target.checked) n[o.quoteLineId] = ""; else delete n[o.quoteLineId]; return n; })} /> }] : []),
              { key: "v", header: "Supplier", cell: (o) => <span><span className="font-medium">{o.vendorName}</span>{o.lowestLanded && <Badge tone="ok" className="ml-1">Lowest landed</Badge>}{o.notAwardableBecause && <Badge tone="bad" className="ml-1">{o.notAwardableBecause}</Badge>}{awards.has(`${line.rfqLineId}:${o.vendorId}`) && <Badge tone="info" className="ml-1">Awarded {formatQty(Number(awards.get(`${line.rfqLineId}:${o.vendorId}`)!.qty))} {o.unit}</Badge>}</span> },
              { key: "q", header: "Offered", numeric: true, cell: (o) => <span>{formatQty(o.qty)} {o.unit}{!o.coversRequired && <span className="block text-xs text-warn-700">part of the need</span>}</span> },
              { key: "p", header: "Price", numeric: true, cell: (o) => <span>{formatMoney(o.unitPrice)}/{o.unit}<span className="block text-xs text-ink-500">{formatMoney(o.baseRate)}/{line.baseUnit}{o.discountPct ? ` · −${o.discountPct}%` : ""}</span></span> },
              { key: "t", header: "Tax", numeric: true, cell: (o) => `${o.taxPct}% · ${formatMoney(o.tax)}` },
              { key: "f", header: "Freight − disc.", numeric: true, cell: (o) => `${formatMoney(o.freightShare)} − ${formatMoney(o.discountShare)}` },
              { key: "l", header: "Landed", numeric: true, cell: (o) => <span className="font-medium">{formatMoney(o.landedCost)}<span className="block text-xs text-ink-500">{formatMoney(o.landedPerBaseUnit)}/{line.baseUnit}</span></span> },
              { key: "d", header: "Delivery · valid", cell: (o) => <span>{o.leadTimeDays !== null ? `${o.leadTimeDays} d` : "—"}<span className={`block text-xs ${o.expired ? "text-bad-600" : "text-ink-500"}`}>{o.validUntil ? `until ${formatDate(o.validUntil)}` : "no expiry given"}</span></span> },
              ...(canAward ? [{ key: "a", header: "Award qty", numeric: true, cell: (o: Offer) => (o.quoteLineId in picked ? <Input className="w-24 text-right" aria-label={`Award quantity ${line.materialName} ${o.vendorName}`} type="number" min="0" step="0.0001" placeholder="all needed" value={picked[o.quoteLineId]} onChange={(e) => setPicked((p) => ({ ...p, [o.quoteLineId]: e.target.value }))} /> : null) }] : []),
            ]} />
        </Card>
      ))}
      {canAward && (
        <Card title="Award">
          <div className="space-y-2">
            <Checkbox label="Award an expired quotation (the supplier confirmed it still stands)" checked={allowExpired} onChange={setAllowExpired} />
            <Checkbox label="Order more than requested (e.g. a full pack)" checked={allowOver} onChange={setAllowOver} />
            <Field label="Reason" name="reason" hint="Required for an exception; kept with the award"><Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} /></Field>
            <Button variant="primary" onClick={() => void award()} loading={busy} disabled={!Object.keys(picked).length}>Award {Object.keys(picked).length} offer{Object.keys(picked).length === 1 ? "" : "s"}</Button>
          </div>
        </Card>
      )}
    </div>
  );
}

/** GET /api/procurement/rfqs/:id/conversion — per supplier, what the purchase order will carry (rfq.ts allocateQuoteCharges). */
type ConversionSupplier = {
  vendorId: string; vendorName: string; reference: string | null; quotedGoods: number; awardedGoods: number; partial: boolean;
  quoteFreight: number; quoteDiscount: number; basis: "NONE" | "AS_QUOTED" | "PRORATED" | "UNRESOLVED"; freight: number | null; discount: number | null; needsDecision: boolean;
};
type ChargeChoice = "UNRESOLVED" | "PRORATED" | "AS_QUOTED";

/**
 * Before any purchase order is raised: one line per supplier with the goods awarded and what happens to the quotation's
 * own freight and discount. A part award never gets a figure the buyer did not choose: agree later (the PO says the
 * charges are unresolved), prorate by value, or take them whole because the supplier confirmed it.
 */
function ConvertDialog({ rfqId, onClose, onDone }: { rfqId: string; onClose: () => void; onDone: (res: { purchaseOrders: Array<{ id: string; number: string }> }) => void }) {
  const preview = useQuery<{ suppliers: ConversionSupplier[] }>(`/api/procurement/rfqs/${rfqId}/conversion`);
  const [choice, setChoice] = useState<Record<string, ChargeChoice>>({});
  const suppliers = preview.data?.suppliers ?? [];
  const charges = Object.fromEntries(Object.entries(choice).filter(([, c]) => c !== "UNRESOLVED"));
  const share = (s: ConversionSupplier) => (s.quotedGoods > 0 ? s.awardedGoods / s.quotedGoods : 0);
  return (
    <FormDialog open onClose={onClose} title="Raise purchase orders" submitLabel="Raise draft purchase orders" size="lg"
      description="One DRAFT purchase order per supplier, with the awarded lines. Nothing is sent to suppliers; submit and approve the orders in Purchase orders."
      onSubmit={() => api<{ purchaseOrders: Array<{ id: string; number: string }> }>(`/api/procurement/rfqs/${rfqId}/purchase-orders`, { method: "POST", body: Object.keys(charges).length ? { charges } : {} })} onDone={onDone}>
      {preview.error ? <ErrorState error={preview.error} onRetry={preview.reload} /> : !preview.data ? <LoadingState /> : (
        <ul className="space-y-3" aria-label="Purchase orders to raise">
          {suppliers.map((s) => (
            <li key={s.vendorId} className="rounded-md border border-ink-100 p-3 text-sm">
              <p className="font-medium text-ink-900">{s.vendorName}{s.reference ? ` · quotation ${s.reference}` : ""}</p>
              <p className="text-ink-600">Goods awarded {formatMoney(s.awardedGoods)}{s.partial ? ` of ${formatMoney(s.quotedGoods)} quoted (part award)` : " (the whole quotation)"}</p>
              {s.basis === "NONE" && <p className="text-ink-500">No freight or quotation discount.</p>}
              {s.basis === "AS_QUOTED" && !s.needsDecision && <p className="text-ink-600">Freight {formatMoney(s.freight ?? 0)} and discount {formatMoney(s.discount ?? 0)} as quoted.</p>}
              {s.needsDecision && (
                <Field label={`Freight ${formatMoney(s.quoteFreight)} and discount ${formatMoney(s.quoteDiscount)} are for the whole quotation`} name={`charges-${s.vendorId}`}
                  hint="Purchase orders hold goods and tax; the charges are written on the order for whoever enters the supplier's bill.">
                  <Select value={choice[s.vendorId] ?? "UNRESOLVED"} onChange={(e) => setChoice((c) => ({ ...c, [s.vendorId]: e.target.value as ChargeChoice }))}>
                    <option value="UNRESOLVED">Agree with the supplier later (marked unresolved)</option>
                    <option value="PRORATED">Prorate by value: freight {formatMoney(Math.round(s.quoteFreight * share(s) * 100) / 100)}, discount {formatMoney(Math.round(s.quoteDiscount * share(s) * 100) / 100)}</option>
                    <option value="AS_QUOTED">Supplier confirmed: whole freight and discount apply</option>
                  </Select>
                </Field>
              )}
            </li>
          ))}
        </ul>
      )}
    </FormDialog>
  );
}

export function RfqDetail({ id }: { id: string }) {
  const { can } = useShell();
  const toast = useToast();
  const q = useQuery<RfqDetailData>(`/api/procurement/rfqs/${id}`);
  const [tab, setTab] = useState<"request" | "quotes" | "compare">("request");
  const [dialog, setDialog] = useState<null | { kind: "quote" | "share"; vendorId: string } | { kind: "invite" }>(null);
  const [converting, setConverting] = useState(false);
  const r = q.data;
  const mayCreate = r ? can("purchase.create") : false;
  const mayApprove = r ? can("purchase.approve") : false;
  const vendorName = useMemo(() => new Map((r?.suppliers ?? []).map((s) => [s.vendorId, s.vendorName])), [r]);
  if (q.loading && !r) return <LoadingState />;
  if (q.error) return <><PageHeader title="Request for quotation" back={{ href: "/procurement/rfqs", label: "Requests" }} /><ErrorState error={q.error} onRetry={q.reload} /></>;
  if (!r) return null;
  const post = (path: string, body: unknown = {}) => () => api(`/api/procurement/rfqs/${r.id}/${path}`, { method: "POST", body });
  const download = async (vendorId?: string) => {
    try {
      const { blob, filename } = await apiDownload(`/api/procurement/rfqs/${r.id}/export`, { query: vendorId ? { vendorId } : {} });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = filename;
      a.click();
      URL.revokeObjectURL(a.href);
      toast.show("Exported. Hand it to the supplier, then record that it was shared.", "ok");
    } catch (e) {
      toast.show(describeError(e), "bad");
    }
  };
  const converted = (res: { purchaseOrders: Array<{ id: string; number: string }> }) => {
    setConverting(false);
    toast.show(`${res.purchaseOrders.length} draft purchase order${res.purchaseOrders.length === 1 ? "" : "s"}: ${res.purchaseOrders.map((p) => p.number).join(", ")}`, "ok");
    q.reload();
  };
  const open = ["ISSUED", "QUOTING"].includes(r.status);
  return (
    <>
      <PageHeader title={`${r.number}${r.title ? ` — ${r.title}` : ""}`} back={{ href: "/procurement/rfqs", label: "Requests" }} badge={<StatusBadge status={r.status} />}
        actions={
          <div className="flex flex-wrap gap-2 print:hidden">
            {r.status === "DRAFT" && mayCreate && <ActionButton variant="primary" action={post("issue", { expectedUpdatedAt: r.updatedAt })} success="Issued: print or export it for the suppliers" onDone={q.reload}>Issue</ActionButton>}
            {r.status !== "DRAFT" && r.status !== "CANCELLED" && <Button onClick={() => window.print()}><Icon name="receipt" /> Print</Button>}
            {r.status !== "DRAFT" && r.status !== "CANCELLED" && <Button onClick={() => void download()}><Icon name="download" /> Export CSV</Button>}
            {r.status === "AWARDED" && mayCreate && <Button variant="primary" onClick={() => setConverting(true)}>Raise purchase orders</Button>}
            {["DRAFT", "ISSUED", "QUOTING", "AWARDED"].includes(r.status) && (r.status === "AWARDED" ? mayApprove : mayCreate) && (
              <ActionButton variant="danger" action={(reason) => post("cancel", { reason, expectedUpdatedAt: r.updatedAt })()} confirm={{ title: "Cancel this request?", message: "Suppliers' quotations stay on record. Purchase orders already raised are not touched.", danger: true, requireNote: true, noteLabel: "Reason", confirmLabel: "Cancel request" }} success="Request cancelled" onDone={q.reload}>Cancel</ActionButton>
            )}
          </div>
        } />
      <ProcureNav />
      {converting && <ConvertDialog rfqId={r.id} onClose={() => setConverting(false)} onDone={converted} />}
      {r.status === "CANCELLED" && <div role="note" className="mb-3 rounded-lg border border-bad-100 bg-bad-50 px-3 py-2 text-sm text-bad-700">Cancelled: {r.cancelReason}</div>}
      {r.purchaseOrders.length > 0 && (
        <div role="status" className="mb-3 rounded-lg border border-ok-100 bg-ok-50 px-3 py-2 text-sm text-ok-700">
          Purchase orders: {r.purchaseOrders.map((p, i) => <span key={p.id}>{i > 0 && ", "}<Link className="font-medium underline" href={`/procurement/purchase-orders/${p.id}`}>{p.number}</Link> ({vendorName.get(p.vendorId) ?? "supplier"}, {humanize(p.status)}, {formatMoney(Number(p.total))})</span>)}. Submit and approve them in Purchase orders.
        </div>
      )}
      <Tabs label="Request view" value={tab} onChange={setTab} options={[{ value: "request", label: "Request" }, { value: "quotes", label: `Suppliers & quotes (${r.quotes.length}/${r.suppliers.length})` }, { value: "compare", label: "Compare & award", hidden: r.status === "DRAFT" }]} />
      {tab === "request" && (
        <div className="space-y-3" data-testid="rfq-printable">
          <Card title="Request">
            <dl className="grid gap-2 text-sm sm:grid-cols-3">
              <div><dt className="text-ink-500">Quotes by</dt><dd>{r.quoteDeadline ? formatDateTime(r.quoteDeadline) : "—"}</dd></div>
              <div><dt className="text-ink-500">Delivery needed</dt><dd>{r.expectedDelivery ? formatDate(r.expectedDelivery) : "—"}</dd></div>
              <div><dt className="text-ink-500">Delivery terms</dt><dd>{r.deliveryTerms ?? "—"}</dd></div>
              {r.requirements && <div className="sm:col-span-3"><dt className="text-ink-500">Quality / specification</dt><dd>{r.requirements}</dd></div>}
              {r.indent && <div><dt className="text-ink-500">From purchase request</dt><dd><Link className="text-brand-600 underline" href={`/procurement/indents/${r.indent.id}`}>{r.indent.number}</Link> ({humanize(r.indent.status)})</dd></div>}
            </dl>
          </Card>
          <DataTable label="Requested items" rows={r.lines} rowKey={(l) => l.id}
            columns={[
              { key: "m", header: "Item", cell: (l) => <span><span className="font-medium">{l.materialName}</span> <span className="text-xs text-ink-500">{l.sku}</span></span> },
              { key: "q", header: "Quantity", numeric: true, cell: (l) => `${formatQty(Number(l.qty))} ${l.unit}` },
              { key: "s", header: "Specification", cell: (l) => l.specification ?? "—" },
            ]} />
        </div>
      )}
      {tab === "quotes" && (
        <>
          {mayCreate && ["DRAFT", "ISSUED", "QUOTING"].includes(r.status) && <div className="mb-2"><Button onClick={() => setDialog({ kind: "invite" })}><Icon name="plus" /> Ask more suppliers</Button></div>}
          <DataTable label="Suppliers" rows={r.suppliers} rowKey={(s) => s.id} empty="No suppliers asked yet"
            columns={[
              { key: "v", header: "Supplier", cell: (s) => <span><span className="font-medium">{s.vendorName}</span>{s.vendorStatus !== "ACTIVE" && <Badge tone="bad" className="ml-1">{humanize(s.vendorStatus)}</Badge>}<span className="block text-xs text-ink-500">{[s.phone, s.email].filter(Boolean).join(" · ")}</span></span> },
              { key: "s", header: "Status", cell: (s) => <span><Badge tone={s.status === "RESPONDED" ? "ok" : s.status === "DECLINED" ? "bad" : "neutral"}>{humanize(s.status)}</Badge>{s.sharedAt && <span className="block text-xs text-ink-500">shared {formatDateTime(s.sharedAt)} · {humanize(s.sharedVia ?? "")}</span>}{s.declinedReason && <span className="block text-xs text-ink-500">{s.declinedReason}</span>}</span> },
              { key: "q", header: "Quotation", cell: (s) => { const qt = r.quotes.find((x) => x.vendorId === s.vendorId); return qt ? <span>{qt.lines.length} item{qt.lines.length === 1 ? "" : "s"}{qt.reference ? ` · ${qt.reference}` : ""}{qt.revision > 1 ? ` · rev ${qt.revision}` : ""}{qt.validUntil && <span className="block text-xs text-ink-500">valid until {formatDate(qt.validUntil)}</span>}</span> : "—"; } },
              {
                key: "a", header: "", cell: (s) => mayCreate && open ? (
                  <div className="flex flex-wrap justify-end gap-1">
                    <Button size="sm" onClick={() => void download(s.vendorId)}>Export</Button>
                    <Button size="sm" onClick={() => setDialog({ kind: "share", vendorId: s.vendorId })}>Shared…</Button>
                    <Button size="sm" variant="primary" onClick={() => setDialog({ kind: "quote", vendorId: s.vendorId })}>{r.quotes.some((x) => x.vendorId === s.vendorId) ? "Revise quote" : "Record quote"}</Button>
                    {!r.quotes.some((x) => x.vendorId === s.vendorId) && s.status !== "DECLINED" && <ActionButton size="sm" action={(reason) => post(`suppliers/${s.vendorId}/declined`, { reason })()} confirm={{ title: "Supplier declined?", message: `${s.vendorName} will not quote.`, note: true, noteLabel: "Reason" }} onDone={q.reload}>Declined</ActionButton>}
                  </div>
                ) : r.status === "DRAFT" && mayCreate ? <ActionButton size="sm" variant="ghost" action={post(`suppliers/${s.vendorId}/remove`)} onDone={q.reload}>Remove</ActionButton> : null,
              },
            ]} />
        </>
      )}
      {tab === "compare" && <ComparePanel rfq={r} mayAward={mayApprove} onAwarded={q.reload} />}
      {dialog?.kind === "quote" && <QuoteDialog rfq={r} vendorId={dialog.vendorId} onClose={() => setDialog(null)} onDone={() => { setDialog(null); q.reload(); }} />}
      {dialog?.kind === "share" && <ShareDialog rfq={r} vendorId={dialog.vendorId} onClose={() => setDialog(null)} onDone={() => { setDialog(null); q.reload(); }} />}
      {dialog?.kind === "invite" && <InviteDialog rfq={r} onClose={() => setDialog(null)} onDone={() => { setDialog(null); q.reload(); }} />}
    </>
  );
}
