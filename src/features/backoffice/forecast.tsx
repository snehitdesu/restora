"use client";

/**
 * Demand forecast (V6 increment 10; docs/v6/FORECASTING_SPECIFICATION.md). Every line says how sure it is and why.
 * A forecast is an estimate: nothing is ordered from this screen. A shortfall can become a DRAFT indent, which goes
 * through the usual approval before any purchase order exists.
 */
import { useState } from "react";
import { api } from "@/lib/api/client";
import { useQuery } from "@/lib/hooks/useApi";
import { useShell } from "@/lib/shellContext";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card, PageHeader } from "@/components/ui/Page";
import { DataTable } from "@/components/ui/Table";
import { Field, FormDialog, Input, Select } from "@/components/ui/Form";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/States";
import { useToast } from "@/components/ui/Toast";

type Forecast =
  | { status: "INSUFFICIENT_HISTORY"; daysOfHistory: number; needed: number; explanation: string }
  | { status: "OK"; total: number; confidence: "HIGH" | "MEDIUM" | "LOW"; explanation: string; days: Array<{ date: string; qty: number; low: number; high: number }> };
type Row = { material: { id: string; name: string; unit: string }; startDate: string; forecast: Forecast; onHand: number; plannedTotal: number | null; shortfall: number | null; override: { total: number; reason: string } | null };
type Result = { startDate: string; horizon: number; modelVersion: string; rows: Row[] };
type Accuracy = { id: string; materialId: string; startDate: string; horizon: number; status: "PENDING" | "EVALUATED"; mape: number | null; wape: number | null };

const n = (v: number | null, unit = "") => (v === null ? "—" : `${Math.round(v * 100) / 100}${unit ? ` ${unit}` : ""}`);
const TONE = { HIGH: "ok", MEDIUM: "warn", LOW: "bad" } as const;

function OverrideDialog({ row, horizon, onClose, onDone }: { row: Row; horizon: number; onClose: () => void; onDone: () => void }) {
  const { outletId } = useShell();
  const [total, setTotal] = useState(String(row.plannedTotal ?? ""));
  const [reason, setReason] = useState("");
  return (
    <FormDialog open onClose={onClose} onDone={onDone} title={`Override ${row.material.name}`} submitLabel="Save override"
      description="Use this for something the history cannot know (a festival, a closed day, a catering order). The model's own number is kept, and its accuracy is still measured."
      onSubmit={() => api("/api/inventory/forecast/overrides", { method: "POST", body: { outletId, materialId: row.material.id, horizon, total: Number(total), reason: reason.trim() } })}>
      <Field label={`Total for ${horizon} days (${row.material.unit})`} name="total" required><Input type="number" min="0" step="0.001" value={total} onChange={(e) => setTotal(e.target.value)} required /></Field>
      <Field label="Reason" name="reason" required><Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} required /></Field>
    </FormDialog>
  );
}

export function ForecastScreen() {
  const { outletId, can } = useShell();
  const toast = useToast();
  const [horizon, setHorizon] = useState("7");
  const [overriding, setOverriding] = useState<Row | null>(null);
  const [busy, setBusy] = useState<"" | "record" | "indent">("");
  const data = useQuery<Result>(outletId ? "/api/inventory/forecast" : null, { outletId: outletId ?? undefined, horizon });
  const accuracy = useQuery<Accuracy[]>(outletId ? "/api/inventory/forecast/accuracy" : null, { outletId: outletId ?? undefined });
  const planner = can("inventory.adjust") || can("purchase.create");
  const short = (data.data?.rows ?? []).filter((r) => (r.shortfall ?? 0) > 0);

  async function record() {
    setBusy("record");
    try {
      const r = await api<{ recorded: number }>("/api/inventory/forecast/record", { method: "POST", body: { outletId, horizon: Number(horizon) } });
      toast.show(`${r.recorded} forecast${r.recorded === 1 ? "" : "s"} recorded for accuracy`, "ok");
      accuracy.reload();
    } catch (e) {
      toast.show(e instanceof Error ? e.message : "Could not record", "bad");
    } finally {
      setBusy("");
    }
  }
  async function draftIndent() {
    setBusy("indent");
    try {
      const r = await api<{ number: string }>("/api/inventory/forecast/draft-indent", { method: "POST", body: { outletId, horizon: Number(horizon), materialIds: short.map((s) => s.material.id) } });
      toast.show(`Draft indent ${r.number} created: check it before sending for approval`, "ok");
    } catch (e) {
      toast.show(e instanceof Error ? e.message : "Could not create the indent", "bad");
    } finally {
      setBusy("");
    }
  }

  return (
    <>
      <PageHeader title="Demand forecast" subtitle="Estimated usage from recent history. An estimate, not a promise: nothing is ordered from here."
        actions={<span className="flex gap-2">
          {planner && <Button onClick={record} loading={busy === "record"}>Record for accuracy</Button>}
          {can("indent.create") && <Button variant="primary" onClick={draftIndent} loading={busy === "indent"} disabled={!short.length}>Draft indent for shortfalls</Button>}
        </span>} />
      <div className="mb-3 max-w-xs">
        <Field label="Horizon" name="horizon"><Select value={horizon} onChange={(e) => setHorizon(e.target.value)}><option value="3">3 days</option><option value="7">7 days</option><option value="14">14 days</option></Select></Field>
      </div>
      {data.error ? <ErrorState error={data.error} onRetry={data.reload} /> : !data.data ? <LoadingState /> : data.data.rows.length === 0 ? (
        <EmptyState title="No usage recorded in the last 8 weeks" hint="Forecasts appear once sales, issues or wastage use stock." icon="chart" />
      ) : (
        <DataTable label="Forecast" rows={data.data.rows} rowKey={(r) => r.material.id}
          columns={[
            { key: "m", header: "Material", cell: (r) => r.material.name },
            { key: "f", header: `Next ${data.data!.horizon} days`, numeric: true, cell: (r) => (r.forecast.status === "OK" ? n(r.forecast.total, r.material.unit) : "—") },
            { key: "c", header: "Confidence", cell: (r) => (r.forecast.status === "OK" ? <Badge tone={TONE[r.forecast.confidence]}>{r.forecast.confidence.toLowerCase()}</Badge> : <Badge tone="neutral">Insufficient history</Badge>) },
            { key: "w", header: "Why", cell: (r) => <span className="text-xs text-ink-600" data-testid={`why-${r.material.id}`}>{r.forecast.explanation}</span> },
            { key: "o", header: "Override", cell: (r) => (r.override ? <span className="text-xs">{n(r.override.total, r.material.unit)}<span className="block text-ink-500">{r.override.reason}</span></span> : "—") },
            { key: "h", header: "On hand", numeric: true, cell: (r) => n(r.onHand, r.material.unit) },
            { key: "s", header: "Short by", numeric: true, cell: (r) => (r.shortfall ? <span className="text-bad-600">{n(r.shortfall, r.material.unit)}</span> : "—") },
            { key: "x", header: "", cell: (r) => (planner ? <Button size="sm" onClick={() => setOverriding(r)}>Override</Button> : null) },
          ]} />
      )}
      <Card title="Accuracy of recorded forecasts" className="mt-4">
        <DataTable label="Forecast accuracy" rows={accuracy.data ?? []} rowKey={(a) => a.id} loading={accuracy.loading} error={accuracy.error} onRetry={accuracy.reload} empty="No forecasts recorded yet"
          columns={[
            { key: "d", header: "From", cell: (a) => a.startDate },
            { key: "h", header: "Days", numeric: true, cell: (a) => a.horizon },
            { key: "m", header: "Material", cell: (a) => data.data?.rows.find((r) => r.material.id === a.materialId)?.material.name ?? a.materialId },
            { key: "s", header: "Status", cell: (a) => (a.status === "PENDING" ? <Badge tone="neutral">Pending: horizon not over</Badge> : <Badge tone="info">Measured</Badge>) },
            { key: "p", header: "MAPE", numeric: true, cell: (a) => (a.mape === null ? "—" : `${a.mape}%`) },
            { key: "w", header: "WAPE", numeric: true, cell: (a) => (a.wape === null ? "—" : `${a.wape}%`) },
          ]} />
      </Card>
      {overriding && <OverrideDialog row={overriding} horizon={Number(horizon)} onClose={() => setOverriding(null)} onDone={() => { setOverriding(null); data.reload(); }} />}
    </>
  );
}
