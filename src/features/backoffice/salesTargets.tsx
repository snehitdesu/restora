"use client";

/**
 * Settings → Sales targets (Owner Dashboard Slice 1C): the owner's daily net-sales targets (ex-tax) per weekday, with
 * per-date overrides (a festival day, a catering day). The owner view shows today's sales against the day's target.
 * Owner / Admin only (dashboard.owner); the server enforces it (services/salesTargets.ts).
 */
import { useEffect, useState } from "react";
import { api, describeError } from "@/lib/api/client";
import { useQuery } from "@/lib/hooks/useApi";
import { useShell } from "@/lib/shellContext";
import { formatDate, formatMoney } from "@/lib/format";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { Field, FormDialog, Input } from "@/components/ui/Form";
import { DataTable } from "@/components/ui/Table";
import { Card, PageHeader } from "@/components/ui/Page";
import { ActionButton } from "@/components/ui/Confirm";
import { useToast } from "@/components/ui/Toast";

export type SalesTargets = { weekdays: (number | null)[]; overrides: { date: string; amount: number }[] };
export const SALES_TARGETS_PATH = "/api/master/sales-targets";
/** Displayed Monday first; the API is Sunday = 0. */
export const WEEKDAYS: { dow: number; label: string }[] = [
  { dow: 1, label: "Monday" }, { dow: 2, label: "Tuesday" }, { dow: 3, label: "Wednesday" }, { dow: 4, label: "Thursday" },
  { dow: 5, label: "Friday" }, { dow: 6, label: "Saturday" }, { dow: 0, label: "Sunday" },
];

/** "" → null (no target); otherwise a positive number with at most 2 decimals, or an error message. */
export function parseTarget(raw: string): { value: number | null } | { error: string } {
  const t = raw.trim().replace(/,/g, "");
  if (!t) return { value: null };
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return { error: "Use a whole amount or up to 2 decimals" };
  const v = Number(t);
  return v > 0 ? { value: v } : { error: "Leave it empty for no target" };
}

export function SalesTargetsScreen() {
  const { outletId } = useShell();
  const toast = useToast();
  const q = useQuery<SalesTargets>(outletId ? SALES_TARGETS_PATH : null, { outletId: outletId ?? undefined });
  const [draft, setDraft] = useState<string[]>(["", "", "", "", "", "", ""]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [override, setOverride] = useState({ date: "", amount: "" });

  useEffect(() => {
    if (q.data) setDraft(q.data.weekdays.map((v) => (v === null ? "" : String(v))));
  }, [q.data]);

  const parsed = draft.map(parseTarget);
  const firstError = parsed.findIndex((p) => "error" in p);
  const dirty = q.data ? parsed.some((p, i) => "value" in p && p.value !== q.data!.weekdays[i]) : false;

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const r = await api<SalesTargets & { changed: number }>(SALES_TARGETS_PATH, { method: "PATCH", body: { outletId, weekdays: parsed.map((p) => ("value" in p ? p.value : null)) } });
      toast.show(r.changed ? "Targets saved" : "Nothing changed", "ok");
      q.reload();
    } catch (e) {
      setError(describeError(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <PageHeader title="Sales targets" subtitle="Daily net sales the owner aims for (ex-tax)"
        actions={<Button variant="primary" onClick={() => setAdding(true)} disabled={!outletId}><Icon name="plus" /> Target for a date</Button>} />
      <Card className="mb-4">
        <p className="text-sm text-ink-700">
          The owner view on the Dashboard shows today&apos;s net sales (after discounts and refunds, before tax) against the day&apos;s target. A target set
          for a particular date replaces that weekday&apos;s target. Leave a day empty for no target. Targets are only visible to the Owner and Admins.
        </p>
      </Card>

      <Card className="mb-6">
        <h2 className="mb-3 text-sm font-semibold text-ink-900">Every week</h2>
        {q.error ? (
          <p role="alert" className="text-sm text-bad-700">Could not load the targets: {describeError(q.error)}</p>
        ) : (
          <form onSubmit={(e) => { e.preventDefault(); if (firstError < 0 && dirty) void save(); }}>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {WEEKDAYS.map(({ dow, label }) => {
                const p = parsed[dow];
                return (
                  <Field key={dow} label={label} name={`dow-${dow}`} hint={"error" in p ? <span role="alert" className="text-bad-700">{p.error}</span> : undefined}>
                    <Input inputMode="decimal" value={draft[dow]} disabled={q.loading} placeholder="No target"
                      onChange={(e) => setDraft(draft.map((v, i) => (i === dow ? e.target.value : v)))} />
                  </Field>
                );
              })}
            </div>
            {error && <p role="alert" className="mt-3 text-sm text-bad-700">{error}</p>}
            <div className="mt-4 flex justify-end">
              <Button type="submit" variant="primary" disabled={!dirty || firstError >= 0 || saving}>{saving ? "Saving…" : "Save weekly targets"}</Button>
            </div>
          </form>
        )}
      </Card>

      <h2 className="mb-2 text-sm font-semibold text-ink-900">Targets for particular dates</h2>
      <DataTable label="Date targets" rows={q.data?.overrides ?? []} rowKey={(r) => r.date} loading={q.loading}
        empty="No date targets" emptyHint="Use Target for a date for a festival or a catering day."
        columns={[
          { key: "d", header: "Date", cell: (r) => <span className="font-medium text-ink-900">{formatDate(r.date)}</span> },
          { key: "a", header: "Target", cell: (r) => formatMoney(r.amount) },
          {
            key: "x", header: "", cell: (r) => (
              <div className="flex justify-end">
                <ActionButton size="sm" variant="danger" action={() => api(SALES_TARGETS_PATH, { method: "PATCH", body: { outletId, overrides: [{ date: r.date, amount: null }] } })}
                  confirm={{ title: `Remove the target for ${formatDate(r.date)}?`, message: "That day will use its weekday target again.", danger: true, confirmLabel: "Remove" }}
                  success="Date target removed" onDone={q.reload}>Remove</ActionButton>
              </div>
            ),
          },
        ]} />

      <FormDialog
        open={adding}
        onClose={() => { setAdding(false); setOverride({ date: "", amount: "" }); }}
        title="Target for a date"
        description="Replaces the weekday target on that one day."
        submitLabel="Save"
        size="sm"
        onSubmit={() => {
          const p = parseTarget(override.amount);
          if ("error" in p) throw new Error(p.error);
          if (p.value === null) throw new Error("Enter the target amount");
          return api(SALES_TARGETS_PATH, { method: "PATCH", body: { outletId, overrides: [{ date: override.date, amount: p.value }] } });
        }}
        onDone={() => { setAdding(false); setOverride({ date: "", amount: "" }); q.reload(); }}
      >
        <Field label="Date" name="date" required><Input type="date" value={override.date} onChange={(e) => setOverride({ ...override, date: e.target.value })} required /></Field>
        <Field label="Target (net sales, ex-tax)" name="amount" required><Input inputMode="decimal" value={override.amount} onChange={(e) => setOverride({ ...override, amount: e.target.value })} required /></Field>
      </FormDialog>
    </>
  );
}
