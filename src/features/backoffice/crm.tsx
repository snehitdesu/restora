"use client";

/**
 * CRM screens: customer directory, customer profile (stats, order history,
 * loyalty ledger), segments and guest feedback. Segments, spend, loyalty
 * balances and point movements are all computed server-side; the UI only asks
 * for them. Loyalty changes go through the loyalty service (loyalty.manage).
 */
import { useRouterWithWatchdog } from "@/lib/navigation";
import { useState } from "react";
import { api } from "@/lib/api/client";
import { useQuery, usePaged } from "@/lib/hooks/useApi";
import { useShell } from "@/lib/shellContext";
import { formatDate, formatDateTime, formatMoney, humanize, shortRef } from "@/lib/format";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { Badge } from "@/components/ui/Badge";
import { Field, FormDialog, Input, Textarea, opt } from "@/components/ui/Form";
import { DataTable, Pager } from "@/components/ui/Table";
import { Card, Details, PageHeader, StatusBadge, Stat, Tabs } from "@/components/ui/Page";
import { LoadingState, ErrorState, NotFoundState } from "@/components/ui/States";
import { FilterBar, SearchInput, SelectFilter } from "@/components/ui/Filters";
import { CustomerGrowth } from "@/features/backoffice/growthCustomer";
import { ImportDialog } from "@/features/backoffice/bulkImport";

export type Customer = { id: string; name: string; phone: string | null; email: string | null; birthday: string | null; notes: string | null; createdAt: string };
type Stats = { customerId: string; orders: number; totalSpend: number; avgOrderValue: number; firstOrderAt: string | null; lastOrderAt: string | null; loyaltyPoints: number };
type OrderRow = { id: string; outletId: string; invoiceNo: string | null; channel: string; status: string; total: string; createdAt: string; items: Array<{ name: string; qty: number }> };
type LoyaltyTxn = { id: string; type: string; points: number; orderId: string | null; note: string | null; createdAt: string };
type SegmentRow = { customerId: string; name: string; segment: string; orders: number; totalSpend: number; lastOrderAt: string | null };

const SEGMENTS = ["NEW", "RETURNING", "VIP", "INACTIVE"] as const;
const SEGMENT_TONE: Record<string, "neutral" | "info" | "ok" | "warn" | "bad"> = { NEW: "info", RETURNING: "ok", VIP: "warn", INACTIVE: "neutral" };

// ============================================================
// Customer form (create / edit)
// ============================================================

function CustomerDialog({ open, onClose, onDone, customer }: { open: boolean; onClose: () => void; onDone: (c: Customer) => void; customer?: Customer }) {
  const [name, setName] = useState(customer?.name ?? "");
  const [phone, setPhone] = useState(customer?.phone ?? "");
  const [email, setEmail] = useState(customer?.email ?? "");
  const [birthday, setBirthday] = useState(customer?.birthday ? customer.birthday.slice(0, 10) : "");
  const [notes, setNotes] = useState(customer?.notes ?? "");
  const body = { name: name.trim(), phone: opt(phone), email: opt(email), birthday: opt(birthday), notes: opt(notes) };
  return (
    <FormDialog open={open} onClose={onClose} title={customer ? `Edit ${customer.name}` : "New customer"} submitLabel={customer ? "Save" : "Create customer"}
      onSubmit={() => (customer ? api<Customer>(`/api/customers/${customer.id}`, { method: "PATCH", body }) : api<Customer>("/api/customers", { method: "POST", body }))} onDone={onDone}>
      <Field label="Name" name="name" required><Input value={name} onChange={(e) => setName(e.target.value)} required maxLength={120} /></Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Phone" name="phone" hint="Digits only, optional leading +"><Input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={16} /></Field>
        <Field label="Email" name="email"><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={200} /></Field>
      </div>
      <Field label="Birthday" name="birthday"><Input type="date" value={birthday} onChange={(e) => setBirthday(e.target.value)} /></Field>
      <Field label="Notes" name="notes"><Textarea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} /></Field>
    </FormDialog>
  );
}

// ============================================================
// Directory
// ============================================================

/**
 * Customers (Stage A5, D4): the Owner (customer.export) browses and searches the whole customer list; everyone else
 * with customer.view looks up ONE guest by their full phone number. The server enforces the same split
 * (crm.findCustomer), so a list is never requested by someone who cannot have it.
 */
export function CustomersScreen() {
  const { canOrg } = useShell();
  return canOrg("customer.export") ? <CustomerList /> : <CustomerLookup />;
}

/** One guest by their full phone number: no list, no partial matches. */
export function CustomerLookup() {
  const router = useRouterWithWatchdog();
  const { can } = useShell();
  const [phone, setPhone] = useState("");
  const [result, setResult] = useState<Customer[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [importing, setImporting] = useState(false);
  const cleaned = phone.replace(/[\s()-]/g, "");
  const lookup = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!/^\+?[0-9]{6,15}$/.test(cleaned)) { setResult(null); setError("Enter the guest's full phone number (6–15 digits)."); return; }
    try { setResult(await api<Customer[]>("/api/customers", { query: { phone: cleaned } })); } catch (err) { setResult(null); setError(err instanceof Error ? err.message : "Lookup failed"); }
  };
  return (
    <>
      <PageHeader title="Customer lookup" subtitle="Find one guest by their full phone number. The full customer list is available to the Owner only." actions={can("customer.manage") && <><Button onClick={() => setImporting(true)}><Icon name="upload" /> Import customers</Button><Button variant="primary" onClick={() => setOpen(true)}><Icon name="plus" /> New customer</Button></>} />
      <form onSubmit={lookup} className="mb-4 flex max-w-md items-end gap-2" role="search" aria-label="Customer lookup">
        <Field label="Phone number" name="phone"><Input type="tel" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="e.g. 9876543210" autoComplete="off" /></Field>
        <Button type="submit" variant="primary">Look up</Button>
      </form>
      {error && <p className="mb-3 text-sm text-bad-700" role="alert">{error}</p>}
      {result && (result.length === 0
        ? <p className="text-sm text-ink-600">No guest has this phone number.</p>
        : (
          <Card title="Guest">
            <div className="flex items-center justify-between gap-3">
              <span><span className="font-medium text-ink-900">{result[0].name}</span><span className="block text-xs text-ink-500">{[result[0].phone, result[0].email].filter(Boolean).join(" · ")}</span></span>
              <Button size="sm" onClick={() => router.push(`/customers/${result[0].id}`)}>Open</Button>
            </div>
          </Card>
        ))}
      <CustomerDialog open={open} onClose={() => setOpen(false)} onDone={(c) => router.push(`/customers/${c.id}`)} />
      {importing && <ImportDialog kind="customers" onClose={() => setImporting(false)} onDone={() => undefined} />}
    </>
  );
}

/** The whole customer list with search: bulk customer data, the Owner's (customer.export). */
function CustomerList() {
  const router = useRouterWithWatchdog();
  const { can } = useShell();
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState(false);
  const [importing, setImporting] = useState(false);
  // The endpoint returns a bare array paged by take + cursor (= last id).
  const list = usePaged<Customer>("/api/customers", { search: search || undefined }, 25, { shape: "array" });
  return (
    <>
      <PageHeader title="Customers" subtitle="Guests across the organization" actions={can("customer.manage") && <><Button onClick={() => setImporting(true)}><Icon name="upload" /> Import customers</Button><Button variant="primary" onClick={() => setOpen(true)}><Icon name="plus" /> New customer</Button></>} />
      <FilterBar><SearchInput value={search} onChange={setSearch} placeholder="Name, phone or email…" /></FilterBar>
      <DataTable label="Customers" rows={list.items} rowKey={(r) => r.id} loading={list.loading} error={list.error} onRetry={list.reload}
        empty={search ? "No customers match" : "No customers yet"} onRowClick={(r) => router.push(`/customers/${r.id}`)}
        columns={[
          { key: "n", header: "Name", cell: (r) => <span className="font-medium text-ink-900">{r.name}</span> },
          { key: "p", header: "Phone", cell: (r) => r.phone ?? "—" },
          { key: "e", header: "Email", cell: (r) => r.email ?? "—" },
          { key: "c", header: "Since", cell: (r) => formatDate(r.createdAt) },
        ]} />
      <Pager {...list} />
      <CustomerDialog open={open} onClose={() => setOpen(false)} onDone={(c) => router.push(`/customers/${c.id}`)} />
      {importing && <ImportDialog kind="customers" onClose={() => setImporting(false)} onDone={list.reload} />}
    </>
  );
}

// ============================================================
// Profile
// ============================================================

type LoyaltyAction = "adjust" | "redeem" | "expire";

function LoyaltyDialog({ customerId, action, balance, onClose, onDone }: { customerId: string; action: LoyaltyAction; balance: number; onClose: () => void; onDone: () => void }) {
  const [points, setPoints] = useState("");
  const [note, setNote] = useState("");
  const titles: Record<LoyaltyAction, string> = { adjust: "Adjust points", redeem: "Redeem points", expire: "Expire points" };
  return (
    <FormDialog open onClose={onClose} title={titles[action]} submitLabel={titles[action]} danger={action === "expire"}
      description={action === "adjust" ? "Goodwill or correction. Use a negative number to deduct; the balance can never go below zero." : `Current balance: ${balance} points.`}
      onSubmit={() => api(`/api/loyalty/${action}`, { method: "POST", body: { customerId, points: Number(points), note: opt(note) } })} onDone={onDone}>
      <Field label="Points" name="points" required><Input type="number" inputMode="numeric" step={1} min={action === "adjust" ? undefined : 1} required value={points} onChange={(e) => setPoints(e.target.value)} /></Field>
      <Field label="Note" name="note" required={action === "adjust"} hint={action === "adjust" ? "Required (min 3 characters) — recorded in the audit trail" : undefined}>
        <Textarea value={note} onChange={(e) => setNote(e.target.value)} required={action === "adjust"} minLength={action === "adjust" ? 3 : undefined} maxLength={500} />
      </Field>
    </FormDialog>
  );
}

/** A guest's data rights (Owner): everything held about them as one file. */
async function downloadGuestData(id: string, name: string) {
  const data = await api<unknown>(`/api/customers/${id}/data-export`);
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
  a.download = `guest-data-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "guest"}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
}

/** Erase a guest's personal details (Owner); bills and tax invoices stay, as the law requires. */
function EraseGuestDialog({ id, name, onClose, onDone }: { id: string; name: string; onClose: () => void; onDone: () => void }) {
  const [confirmName, setConfirmName] = useState("");
  const [reason, setReason] = useState("");
  return (
    <FormDialog open onClose={onClose} title={`Erase ${name}?`} submitLabel="Erase for good"
      description="Removes this guest's name, phone, e-mail, birthday, notes, addresses, consents and loyalty points, and the contact details on their bookings. Bills and tax invoices stay (the law requires keeping them) but no longer name the guest. This cannot be undone."
      onSubmit={() => api(`/api/customers/${id}/erase`, { method: "POST", body: { confirmName, reason } })} onDone={onDone}>
      <Field label="Why" name="reason" required hint="For example: the guest asked by phone on 30 Nov"><Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} required /></Field>
      <Field label={`Type the guest's name (${name}) to confirm`} name="confirmName" required><Input value={confirmName} onChange={(e) => setConfirmName(e.target.value)} required /></Field>
    </FormDialog>
  );
}

export function CustomerDetail({ id }: { id: string }) {
  const { can, outlets, feature } = useShell();
  const customer = useQuery<Customer | null>(`/api/customers/${id}`);
  const stats = useQuery<Stats>(`/api/customers/${id}/stats`);
  const [tab, setTab] = useState<"orders" | "loyalty" | "growth">("orders");
  const orders = usePaged<OrderRow>(tab === "orders" ? `/api/customers/${id}/orders` : null);
  const [loyaltyCursor, setLoyaltyCursor] = useState<string[]>([]);
  const loyalty = useQuery<{ balance: number; history: { items: LoyaltyTxn[]; nextCursor: string | null } }>(`/api/loyalty/customers/${id}`, { take: 25, cursor: loyaltyCursor.at(-1) });
  const [editing, setEditing] = useState(false);
  const [erasing, setErasing] = useState(false);
  const [loyaltyAction, setLoyaltyAction] = useState<LoyaltyAction | null>(null);
  const outletName = (oid: string) => outlets.find((o) => o.id === oid)?.name ?? `#${shortRef(oid)}`;
  const refresh = () => { stats.reload(); loyalty.reload(); };

  if (customer.loading && !customer.data) return <LoadingState />;
  if (customer.error) return <ErrorState error={customer.error} onRetry={customer.reload} />;
  const c = customer.data;
  if (!c) return <NotFoundState />;
  const balance = loyalty.data?.balance ?? stats.data?.loyaltyPoints ?? 0;
  return (
    <>
      <PageHeader title={c.name} subtitle={[c.phone, c.email].filter(Boolean).join(" · ") || undefined} back={{ href: "/customers", label: "Customers" }}
        actions={<span className="flex flex-wrap gap-2">
          {can("customer.manage") && <Button onClick={() => setEditing(true)}><Icon name="edit" /> Edit</Button>}
          {can("customer.export") && <Button variant="secondary" onClick={() => void downloadGuestData(id, c.name)}>Download data</Button>}
          {can("customer.export") && <Button variant="danger" onClick={() => setErasing(true)}>Erase guest</Button>}
        </span>} />
      {erasing && <EraseGuestDialog id={id} name={c.name} onClose={() => setErasing(false)} onDone={() => { setErasing(false); customer.reload(); }} />}
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Paid orders" value={stats.data ? stats.data.orders : "…"} hint="At outlets you can access" />
        <Stat label="Total spend" value={stats.data ? formatMoney(stats.data.totalSpend) : "…"} />
        <Stat label="Avg order" value={stats.data ? formatMoney(stats.data.avgOrderValue) : "…"} />
        <Stat label="Loyalty points" value={loyalty.data || stats.data ? balance : "…"} />
      </div>
      {stats.error ? <ErrorState error={stats.error} onRetry={stats.reload} compact /> : null}
      <Card className="mb-4">
        <Details cols={4} items={[["Birthday", formatDate(c.birthday)], ["First order", formatDateTime(stats.data?.firstOrderAt)], ["Last order", formatDateTime(stats.data?.lastOrderAt)], ["Customer since", formatDate(c.createdAt)], ["Notes", c.notes]]} />
      </Card>
      <Tabs label="Customer history" value={tab} onChange={setTab} options={[{ value: "orders", label: "Orders" }, { value: "loyalty", label: "Loyalty" }, ...(feature("growth") ? [{ value: "growth" as const, label: "Offers & referrals" }] : [])]} />
      {tab === "growth" && feature("growth") ? (
        <CustomerGrowth customerId={id} hasPhone={Boolean(c.phone)} hasEmail={Boolean(c.email)} />
      ) : tab === "orders" ? (
        <>
          <DataTable label="Order history" rows={orders.items} rowKey={(r) => r.id} loading={orders.loading} error={orders.error} onRetry={orders.reload} empty="No orders"
            columns={[
              { key: "d", header: "Date", cell: (r) => formatDateTime(r.createdAt) },
              { key: "o", header: "Outlet", cell: (r) => outletName(r.outletId) },
              { key: "i", header: "Invoice", cell: (r) => r.invoiceNo ?? `#${shortRef(r.id)}` },
              { key: "ch", header: "Channel", cell: (r) => humanize(r.channel) },
              { key: "s", header: "Status", cell: (r) => <StatusBadge status={r.status} /> },
              { key: "it", header: "Items", cell: (r) => <span className="text-ink-500">{r.items.map((i) => `${i.qty}× ${i.name}`).join(", ") || "—"}</span> },
              { key: "t", header: "Total", numeric: true, cell: (r) => formatMoney(r.total) },
            ]} />
          <Pager {...orders} />
        </>
      ) : (
        <>
          {can("loyalty.manage") && (
            <div className="mb-2 flex flex-wrap gap-2">
              <Button size="sm" onClick={() => setLoyaltyAction("adjust")}>Adjust</Button>
              <Button size="sm" onClick={() => setLoyaltyAction("redeem")} disabled={balance <= 0}>Redeem</Button>
              <Button size="sm" variant="danger" onClick={() => setLoyaltyAction("expire")} disabled={balance <= 0}>Expire</Button>
            </div>
          )}
          <DataTable label="Loyalty history" rows={loyalty.data?.history.items ?? []} rowKey={(r) => r.id} loading={loyalty.loading} error={loyalty.error} onRetry={loyalty.reload} empty="No loyalty activity"
            columns={[
              { key: "d", header: "Date", cell: (r) => formatDateTime(r.createdAt) },
              { key: "t", header: "Type", cell: (r) => humanize(r.type) },
              { key: "p", header: "Points", numeric: true, cell: (r) => <span className={r.points < 0 ? "text-bad-500" : "text-ok-500"}>{r.points > 0 ? "+" : ""}{r.points}</span> },
              { key: "o", header: "Order", cell: (r) => (r.orderId ? `#${shortRef(r.orderId)}` : "—") },
              { key: "n", header: "Note", cell: (r) => r.note ?? "—" },
            ]} />
          <Pager page={loyaltyCursor.length + 1} hasPrev={loyaltyCursor.length > 0 && !loyalty.loading} hasNext={Boolean(loyalty.data?.history.nextCursor) && !loyalty.loading}
            prev={() => setLoyaltyCursor((s) => s.slice(0, -1))} next={() => loyalty.data?.history.nextCursor && setLoyaltyCursor((s) => [...s, loyalty.data!.history.nextCursor!])} />
        </>
      )}
      {editing && <CustomerDialog open customer={c} onClose={() => setEditing(false)} onDone={(u) => customer.setData(() => u)} />}
      {loyaltyAction && <LoyaltyDialog customerId={id} action={loyaltyAction} balance={balance} onClose={() => setLoyaltyAction(null)} onDone={refresh} />}
    </>
  );
}

// ============================================================
// Segments
// ============================================================

export function SegmentsScreen() {
  const router = useRouterWithWatchdog();
  const [segment, setSegment] = useState("");
  const list = usePaged<SegmentRow & { id: string }>("/api/customers/segments", undefined, 100);
  // Segment membership comes from the server; this only filters the loaded page.
  const rows = list.items.filter((r) => !segment || r.segment === segment);
  const counts = Object.fromEntries(SEGMENTS.map((s) => [s, list.items.filter((r) => r.segment === s).length]));
  return (
    <>
      <PageHeader title="Customer segments" subtitle="Rule-based segments from paid orders (VIP, returning, new, inactive)" />
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {SEGMENTS.map((s) => <Stat key={s} label={humanize(s)} value={list.loading && !list.items.length ? "…" : counts[s]} hint="On this page" />)}
      </div>
      <FilterBar><SelectFilter label="Segment" value={segment} onChange={setSegment} options={SEGMENTS} /></FilterBar>
      <DataTable label="Customer segments" rows={rows} rowKey={(r) => r.customerId} loading={list.loading} error={list.error} onRetry={list.reload} empty="No customers" onRowClick={(r) => router.push(`/customers/${r.customerId}`)}
        columns={[
          { key: "n", header: "Customer", cell: (r) => <span className="font-medium text-ink-900">{r.name}</span> },
          { key: "s", header: "Segment", cell: (r) => <Badge tone={SEGMENT_TONE[r.segment] ?? "neutral"}>{humanize(r.segment)}</Badge> },
          { key: "o", header: "Paid orders", numeric: true, cell: (r) => r.orders },
          { key: "sp", header: "Spend", numeric: true, cell: (r) => formatMoney(r.totalSpend) },
          { key: "l", header: "Last order", cell: (r) => formatDate(r.lastOrderAt) },
        ]} />
      <Pager {...list} />
    </>
  );
}
