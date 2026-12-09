"use client";

/**
 * Settings → Operating calendar (Owner Dashboard Slice 1B): the days this outlet plans to be closed, with the reason.
 * The owner view leaves these days out of its comparisons and names them. Adding and removing need outlet.manage;
 * the server enforces it (services/operatingCalendar.ts) and refuses a day the outlet traded.
 */
import { useState } from "react";
import { api } from "@/lib/api/client";
import { useQuery } from "@/lib/hooks/useApi";
import { useShell } from "@/lib/shellContext";
import { formatDate, isoDay } from "@/lib/format";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { Field, FormDialog, Input } from "@/components/ui/Form";
import { DataTable } from "@/components/ui/Table";
import { Card, PageHeader } from "@/components/ui/Page";
import { ActionButton } from "@/components/ui/Confirm";
import { useToast } from "@/components/ui/Toast";

export type ClosureRow = { id: string; date: string; reason: string; createdAt: string };
export const CLOSURES_PATH = "/api/master/closures";

/** "Added 3 days" / "Added 2 days; 1 was already closed" / "All 3 days were already closed". */
export function addedMessage(r: { added: unknown[]; alreadyClosed: string[] }): string {
  const a = r.added.length;
  const k = r.alreadyClosed.length;
  if (!a) return `${k === 1 ? "That day was" : `All ${k} days were`} already closed`;
  return `Added ${a} day${a === 1 ? "" : "s"}${k ? `; ${k} ${k === 1 ? "was" : "were"} already closed` : ""}`;
}

export function OperatingCalendarScreen() {
  const { outletId, outlet, can } = useShell();
  const toast = useToast();
  const today = isoDay(new Date(), outlet?.timezone);
  const list = useQuery<ClosureRow[]>(outletId ? CLOSURES_PATH : null, { outletId: outletId ?? undefined });
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState({ from: today, to: "", reason: "" });
  const manage = can("outlet.manage");
  const rows = list.data ?? [];
  const upcoming = rows.filter((r) => r.date >= today);
  const past = rows.filter((r) => r.date < today).reverse();
  const reset = () => { setAdding(false); setDraft({ from: today, to: "", reason: "" }); };

  const columns = [
    { key: "d", header: "Day", cell: (r: ClosureRow) => <span className="font-medium text-ink-900">{formatDate(r.date)}</span> },
    { key: "r", header: "Reason", cell: (r: ClosureRow) => r.reason },
    {
      key: "a", header: "", cell: (r: ClosureRow) => manage ? (
        <div className="flex justify-end">
          <ActionButton size="sm" variant="danger" action={() => api(`${CLOSURES_PATH}/${r.id}`, { method: "DELETE" })}
            confirm={{ title: `Remove the closure on ${formatDate(r.date)}?`, message: "The owner view will compare this day again like any other trading day.", danger: true, confirmLabel: "Remove" }}
            success="Closure removed" onDone={list.reload}>Remove</ActionButton>
        </div>
      ) : null,
    },
  ];

  return (
    <>
      <PageHeader title="Operating calendar" subtitle="Days this outlet plans to be closed"
        actions={manage && <Button variant="primary" onClick={() => setAdding(true)} disabled={!outletId}><Icon name="plus" /> Add closure</Button>} />
      <Card className="mb-4">
        <p className="text-sm text-ink-700">
          Mark holidays, renovation days or a weekly day off here. The owner view then leaves these days out of its comparisons with earlier weeks and
          names the reason, instead of treating a planned closure as a bad day. Orders are never blocked by a closure.
        </p>
      </Card>
      <h2 className="mb-2 text-sm font-semibold text-ink-900">Coming up</h2>
      <DataTable label="Upcoming closures" rows={upcoming} rowKey={(r) => r.id} loading={list.loading} error={list.error} onRetry={list.reload}
        empty="No planned closures" emptyHint={manage ? "Use Add closure for a holiday or a day off." : undefined} columns={columns} />
      {past.length > 0 && (
        <>
          <h2 className="mb-2 mt-6 text-sm font-semibold text-ink-900">Earlier</h2>
          <DataTable label="Earlier closures" rows={past} rowKey={(r) => r.id} columns={columns} />
        </>
      )}
      <FormDialog
        open={adding}
        onClose={reset}
        title="Add a planned closure"
        description="One day, or a range of up to 62 days. A day the outlet already sold on cannot be marked as closed."
        submitLabel="Add"
        size="sm"
        onSubmit={async () => {
          const r = await api<{ added: ClosureRow[]; alreadyClosed: string[] }>(CLOSURES_PATH, { method: "POST", body: { outletId, from: draft.from, ...(draft.to ? { to: draft.to } : {}), reason: draft.reason.trim() } });
          toast.show(addedMessage(r), "ok");
          return r;
        }}
        onDone={() => { reset(); list.reload(); }}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="From" name="from" required><Input type="date" value={draft.from} onChange={(e) => setDraft({ ...draft, from: e.target.value })} required /></Field>
          <Field label="To (optional)" name="to" hint="Leave empty for one day"><Input type="date" value={draft.to} min={draft.from} onChange={(e) => setDraft({ ...draft, to: e.target.value })} /></Field>
        </div>
        <Field label="Reason" name="reason" required hint="Shown on the owner view, e.g. “Diwali” or “Renovation”"><Input value={draft.reason} onChange={(e) => setDraft({ ...draft, reason: e.target.value })} maxLength={120} required /></Field>
      </FormDialog>
    </>
  );
}
