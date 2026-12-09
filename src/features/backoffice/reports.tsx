"use client";

/**
 * Report center + export jobs. The report list is what the server says the
 * caller may run; filters are sent as-is (date-only strings = outlet business
 * days, resolved server-side); rows are capped and offset-paged by the server.
 * CSV exports go through /api/exports (inline download or background job),
 * which re-authorizes, audits and rate-limits every export.
 */
import { useState } from "react";
import { api, apiDownload, saveBlob } from "@/lib/api/client";
import { useQuery, usePaged } from "@/lib/hooks/useApi";
import { useShell } from "@/lib/shellContext";
import { formatDateTime, formatMoney, humanize, isoDay } from "@/lib/format";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { DataTable, Pager } from "@/components/ui/Table";
import { VarianceTrendChart, type VarianceRow } from "@/features/backoffice/varianceTrend";
import { Card, PageHeader, StatusBadge } from "@/components/ui/Page";
import { ErrorState, LoadingState, EmptyState } from "@/components/ui/States";
import { DateRangeFilter, FilterBar, SelectFilter, type DateRange } from "@/components/ui/Filters";
import { FormAlert, formError } from "@/components/ui/Form";
import { useToast } from "@/components/ui/Toast";
import { REPORT_NOTES, ReportPicker } from "@/features/backoffice/reportPicker";

export type ReportMeta = { id: string; title: string; permission: string; maxRows: number; aggregate: boolean; columns: Array<{ key: string; header: string }> };
type ReportResult = { report: string; title: string; columns: Array<{ key: string; header: string }>; rows: Array<Record<string, unknown>>; rowCount: number; truncated: boolean; offset: number; nextOffset: number | null };
type ExportJob = { id: string; kind: string; status: string; outletId: string | null; rowCount: number | null; error: string | null; downloadable: boolean; createdAt: string; finishedAt: string | null; expiresAt: string | null };

const PAGE = 200;
/** Reports that group by day, week or month: they get a "Group by" choice (sent as `granularity`). */
export const TREND_REPORTS: Record<string, "day" | "week" | "month"> = { SALES_TREND: "day", PURCHASE_TREND: "month", WASTAGE_TREND: "week" };
const MONEY_KEYS = /amount|sales|total|value|cost|revenue|paid|due|spend|profit|margin|refund|discount|tax/i;

/** Render a report cell: numbers in money-like columns as currency, ISO dates as local dates. */
export function renderCell(key: string, v: unknown, tz?: string): string {
  if (v === null || v === undefined || v === "") return "—";
  if (typeof v === "number") return MONEY_KEYS.test(key) && !/count|qty|orders|points|covers|pct/i.test(key) ? formatMoney(v) : String(Math.round(v * 1000) / 1000);
  if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}T/.test(v)) return formatDateTime(v, tz);
  if (typeof v === "boolean") return v ? "Yes" : "No";
  return String(v);
}

export function ReportsScreen() {
  const { can, outletId, outlet } = useShell();
  const toast = useToast();
  const today = isoDay(new Date(), outlet?.timezone);
  const reports = useQuery<ReportMeta[]>("/api/reports");
  const [reportId, setReportId] = useState("");
  const [range, setRange] = useState<DateRange>({ from: today.slice(0, 8) + "01", to: today });
  const [offset, setOffset] = useState<number[]>([0]);
  const [exporting, setExporting] = useState<"inline" | "background" | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [groupBy, setGroupBy] = useState<Record<string, string>>({});
  const selected = reports.data?.find((r) => r.id === reportId) ?? reports.data?.[0];
  const trendDefault = selected ? TREND_REPORTS[selected.id] : undefined;
  const granularity = selected && trendDefault ? groupBy[selected.id] ?? trendDefault : undefined;
  // Date-only strings: the server turns them into the outlet's business days.
  const filters = { outletId: outletId ?? undefined, from: range.from || undefined, to: range.to || undefined, ...(granularity ? { granularity } : {}) };
  const invalid = Boolean(range.from && range.to && range.from > range.to);
  const result = useQuery<ReportResult>(selected && !invalid ? `/api/reports/${selected.id}` : null, { ...filters, limit: PAGE, offset: offset.at(-1) });
  const pick = (id: string) => { setReportId(id); setOffset([0]); };
  const setRangeReset = (r: DateRange) => { setRange(r); setOffset([0]); };

  const doExport = async (mode: "inline" | "background") => {
    if (!selected || exporting) return;
    setExporting(mode);
    setExportError(null);
    try {
      if (mode === "inline") {
        const { blob, filename, headers } = await apiDownload("/api/exports", { method: "POST", body: { report: selected.id, filters, mode } });
        saveBlob(blob, filename);
        toast.show(`Exported ${headers.get("x-row-count") ?? ""} rows${headers.get("x-truncated") === "true" ? " (capped)" : ""}`, "ok");
      } else {
        await api("/api/exports", { method: "POST", body: { report: selected.id, filters, mode } });
        toast.show("Export queued — find it under Exports", "ok");
      }
    } catch (e) {
      setExportError(formError(e));
    } finally {
      setExporting(null);
    }
  };

  if (reports.error) return <><PageHeader title="Reports" /><ErrorState error={reports.error} onRetry={reports.reload} /></>;
  if (!reports.data) return <LoadingState />;
  if (!reports.data.length) return <><PageHeader title="Reports" /><EmptyState title="No reports available" hint="Your role doesn't include any report permissions at this outlet." /></>;
  const r = result.data;
  return (
    <>
      <PageHeader title="Reports" subtitle={`${outlet?.name ?? ""} · business days in the outlet's timezone`}
        actions={(
          <div className="flex flex-wrap items-center gap-2">
            {/* The day's sales summary, printed on the receipt printer (Owner 2026-11-22). */}
            {can("reports.view") && <a href="/reports/day-summary" className="inline-flex h-10 items-center gap-1.5 rounded-md border border-ink-300 bg-paper px-3 text-sm font-medium text-ink-800 hover:bg-ink-50"><Icon name="receipt" /> Day summary</a>}
            {can("export.run") && selected && (
              <>
                <Button onClick={() => doExport("inline")} loading={exporting === "inline"} disabled={invalid}><Icon name="download" /> Download CSV</Button>
                <Button onClick={() => doExport("background")} loading={exporting === "background"} disabled={invalid}>Export in background</Button>
              </>
            )}
          </div>
        )} />
      <FormAlert message={exportError} />
      {/* UI phase 6: the report list (groups, search, favourites) beside the chosen report. */}
      <div className="grid gap-4 lg:grid-cols-[17rem_minmax(0,1fr)]">
      <ReportPicker reports={reports.data} selectedId={selected?.id} onPick={pick} />
      <div className="min-w-0">
      {selected && <h2 className="font-display text-lg font-semibold text-ink-900">{selected.title}</h2>}
      {selected && REPORT_NOTES[selected.id] && <p className="mb-2 mt-0.5 text-sm text-ink-700">{REPORT_NOTES[selected.id]}</p>}
      <FilterBar>
        <DateRangeFilter value={range} onChange={setRangeReset} />
        {selected && granularity && (
          <SelectFilter label="Group by" value={granularity} anyLabel={null}
            onChange={(g) => { setGroupBy((m) => ({ ...m, [selected.id]: g || TREND_REPORTS[selected.id] })); setOffset([0]); }}
            options={[{ value: "day", label: "Day" }, { value: "week", label: "Week (Mon–Sun)" }, { value: "month", label: "Month" }]} />
        )}
      </FilterBar>
      {invalid ? <p className="text-sm text-bad-500">The start date must be on or before the end date.</p> : result.error ? <ErrorState error={result.error} onRetry={result.reload} /> : (
        <>
          {r?.report === "COUNT_VARIANCE_TREND" && r.rows.length > 0 && <VarianceTrendChart rows={r.rows as unknown as VarianceRow[]} />}
          {r && r.rows.length > 0 && <ReportTotals columns={r.columns} rows={r.rows} partial={r.truncated} />}
          {r?.truncated && <p className="mb-2 text-xs text-ink-500">Showing rows {r.offset + 1}–{r.offset + r.rowCount}. More rows are available.</p>}
          <DataTable<Record<string, unknown>> label={selected?.title ?? "Report"} rows={r?.rows ?? []} rowKey={(row) => JSON.stringify(row)} loading={result.loading} empty="No rows for this period. Try a wider date range, or check that the days you picked had settled orders."
            columns={(r?.columns ?? selected?.columns ?? []).map((c) => ({ key: c.key, header: c.header, numeric: r?.rows.some((row) => typeof row[c.key] === "number"), cell: (row) => renderCell(c.key, row[c.key], outlet?.timezone) }))} />
          <Pager page={offset.length} hasPrev={offset.length > 1 && !result.loading} hasNext={Boolean(r?.nextOffset) && !result.loading} prev={() => setOffset((o) => o.slice(0, -1))} next={() => r?.nextOffset && setOffset((o) => [...o, r.nextOffset!])} />
        </>
      )}
      </div>
      </div>
    </>
  );
}

// ============================================================
// Export jobs
// ============================================================

export function ExportsScreen() {
  const { outlets } = useShell();
  const [status, setStatus] = useState("");
  const [downloading, setDownloading] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const list = usePaged<ExportJob>("/api/exports");
  const rows = list.items.filter((j) => !status || j.status === status);
  const pending = list.items.some((j) => j.status === "PENDING" || j.status === "RUNNING");
  const download = async (job: ExportJob) => {
    setDownloading(job.id);
    setErr(null);
    try {
      const { blob, filename } = await apiDownload(`/api/exports/${job.id}/download`);
      saveBlob(blob, filename);
    } catch (e) {
      setErr(formError(e));
    } finally {
      setDownloading(null);
    }
  };
  return (
    <>
      <PageHeader title="Exports" subtitle="CSV export jobs (yours; org-wide roles see all)" actions={<Button onClick={list.reload} aria-label="Refresh exports"><Icon name="refresh" /> Refresh</Button>} />
      <FormAlert message={err} />
      {pending && <Card className="mb-3"><p className="text-sm text-ink-700">Some exports are still running — refresh to update their status.</p></Card>}
      <FilterBar><SelectFilter label="Status" value={status} onChange={setStatus} options={["PENDING", "RUNNING", "SUCCESS", "FAILED", "EXPIRED"]} /></FilterBar>
      <DataTable label="Export jobs" rows={rows} rowKey={(j) => j.id} loading={list.loading} error={list.error} onRetry={list.reload} empty="No exports yet — run one from Reports"
        columns={[
          { key: "c", header: "Requested", cell: (j) => formatDateTime(j.createdAt) },
          { key: "k", header: "Report", cell: (j) => humanize(j.kind) },
          { key: "o", header: "Outlet", cell: (j) => (j.outletId ? outlets.find((o) => o.id === j.outletId)?.name ?? "Other outlet" : "All") },
          { key: "s", header: "Status", cell: (j) => <StatusBadge status={j.status} /> },
          { key: "r", header: "Rows", numeric: true, cell: (j) => j.rowCount ?? "—" },
          { key: "f", header: "Finished", cell: (j) => formatDateTime(j.finishedAt) },
          { key: "e", header: "", cell: (j) => (j.downloadable ? <Button size="sm" onClick={() => download(j)} loading={downloading === j.id}><Icon name="download" /> Download</Button> : j.status === "FAILED" ? <span className="text-xs text-bad-500">{j.error ?? "Failed"}</span> : j.status === "EXPIRED" ? <span className="text-xs text-ink-500">Expired</span> : j.status === "SUCCESS" ? <span className="text-xs text-ink-500">Downloaded inline</span> : null) },
        ]} />
      <Pager {...list} />
    </>
  );
}

/**
 * Totals of a report's money columns above its table (UI pass 5): up to four, summed over the rows shown. When the
 * report has more rows than one page, the cards say so (the CSV export has all of them).
 */
function ReportTotals({ columns, rows, partial }: { columns: Array<{ key: string; header: string }>; rows: Array<Record<string, unknown>>; partial: boolean }) {
  const money = columns.filter((c) => MONEY_KEYS.test(c.key) && !/count|qty|orders|points|covers|pct|rate/i.test(c.key) && rows.every((r) => r[c.key] === null || r[c.key] === undefined || typeof r[c.key] === "number")).slice(0, 4);
  if (money.length === 0) return null;
  return (
    <ul aria-label="Totals" className="mb-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
      {money.map((c) => (
        <li key={c.key} className="rounded-xl border border-ink-200/70 bg-paper p-3 shadow-card">
          <p className="text-xs font-semibold uppercase tracking-eyebrow text-ink-600">{c.header}</p>
          <p className="mt-1 font-display text-xl font-semibold tabular-nums text-ink-900">{formatMoney(rows.reduce((a, r) => a + (typeof r[c.key] === "number" ? (r[c.key] as number) : 0), 0))}</p>
          {partial && <p className="text-xs text-ink-600">Rows on this page</p>}
        </li>
      ))}
    </ul>
  );
}
