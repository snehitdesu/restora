"use client";

/**
 * Help & support (must-do: a support button and a one-click diagnostics export). For the people who run the outlet:
 * plain-language checks first, then the support report (no personal data or secrets, services/supportDiagnostics.ts)
 * to copy or download and send to RESTORA support.
 */
import { useState } from "react";
import { useShell } from "@/lib/shellContext";
import { useQuery } from "@/lib/hooks/useApi";
import { formatDateTime } from "@/lib/format";
import { Button } from "@/components/ui/Button";
import { Card, PageHeader } from "@/components/ui/Page";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/States";
import { STATUS_PAGE_URL } from "@/constants/support";

export type SupportReport = { generatedAt: string; hints: string[]; [key: string]: unknown };

export function SupportScreen() {
  const { outletId, outlet, can } = useShell();
  const allowed = Boolean(outletId) && can("outlet.manage");
  const q = useQuery<SupportReport>(allowed ? "/api/system/diagnostics" : null, { outletId: outletId ?? undefined });
  const [copied, setCopied] = useState(false);
  if (!allowed) return <EmptyState title="Help & support" hint="The outlet's owner or manager can open the support report." icon="shield" />;
  if (q.error) return <ErrorState error={q.error} onRetry={q.reload} />;
  if (!q.data) return <LoadingState />;
  const report = q.data;
  const text = JSON.stringify(report, null, 2);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  const download = () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type: "application/json" }));
    a.download = `restora-support-report-${(outlet?.code ?? "outlet").toLowerCase()}-${report.generatedAt.slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  };
  return (
    <>
      <PageHeader title="Help & support" subtitle={outlet ? `Checks for ${outlet.name}` : undefined} />
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Things to check first">
          {report.hints.length ? (
            <ul className="list-disc space-y-1 pl-5 text-sm text-ink-800" aria-label="Checks">{report.hints.map((h) => <li key={h}>{h}</li>)}</ul>
          ) : (
            <p className="text-sm text-ink-700">Nothing stands out: printers, orders and guest requests look normal.</p>
          )}
          <p className="mt-2 text-xs text-ink-500">Checked {formatDateTime(report.generatedAt, outlet?.timezone)}.</p>
        </Card>
        <Card title="Is RESTORA itself down?">
          <p className="text-sm text-ink-700">The status page shows whether the RESTORA website is up right now and how it has been over the past days.</p>
          <a href={STATUS_PAGE_URL} target="_blank" rel="noopener noreferrer" className="mt-2 inline-block text-sm font-medium text-brand-700 underline underline-offset-2">Open the RESTORA status page</a>
        </Card>
        <Card title="Support report">
          <p className="text-sm text-ink-700">If something still does not work, send this report to RESTORA support with a line about what happened. It holds counts, states and short error texts only: no guest details, passwords or keys.</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button variant="primary" onClick={copy}>{copied ? "Copied" : "Copy report"}</Button>
            <Button variant="secondary" onClick={download}>Download report</Button>
            <Button variant="secondary" onClick={() => { setCopied(false); q.reload(); }}>Check again</Button>
          </div>
        </Card>
      </div>
    </>
  );
}
