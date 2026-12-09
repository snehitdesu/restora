"use client";

/**
 * Settings → Terminals → Print stations (Option A, cloud-hosted restaurants). A print station is a counter PC's
 * credential to print this outlet's bills and kitchen tickets on its own Windows printer. The token is shown ONCE, when
 * the station is created, to be pasted into RESTORA on that counter PC (Restaurant Mode… → cloud → print station token).
 * Owner only (org.manage); creating and revoking ask for the password again. The server enforces all of it
 * (services/printStations.ts) and accepts stations only when it runs with PRINT_STATIONS_ENABLED=1.
 */
import { useState } from "react";
import { api } from "@/lib/api/client";
import { useQuery } from "@/lib/hooks/useApi";
import { useShell } from "@/lib/shellContext";
import { formatDateTime } from "@/lib/format";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { Badge } from "@/components/ui/Badge";
import { Dialog } from "@/components/ui/Dialog";
import { Field, FormDialog, Input } from "@/components/ui/Form";
import { DataTable } from "@/components/ui/Table";
import { Card } from "@/components/ui/Page";
import { ActionButton } from "@/components/ui/Confirm";

export const PRINT_STATIONS_PATH = "/api/print/stations";
export type OfflineInfo = { enabled: boolean; series: string | null; lastSyncAt: string | null; pending: number; offlineSince: string | null };
export type PrintStationRow = { id: string; outletId: string; name: string; createdAt: string; lastSeenAt: string | null; revoked: boolean; offline?: OfflineInfo };

export function PrintStationsSection() {
  const { outletId, outlet, can } = useShell();
  const manage = can("org.manage");
  const list = useQuery<{ enabled: boolean; stations: PrintStationRow[] }>(manage && outletId ? PRINT_STATIONS_PATH : null, { outletId: outletId ?? undefined });
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [created, setCreated] = useState<{ name: string; token: string } | null>(null);
  const [skipping, setSkipping] = useState<PrintStationRow | null>(null);
  const [skipNumber, setSkipNumber] = useState("");
  const [skipReason, setSkipReason] = useState("");
  const [copied, setCopied] = useState(false);

  if (!manage || !list.data?.enabled) return null;
  const rows = list.data.stations;

  return (
    <section className="mt-8" aria-labelledby="print-stations-heading">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 id="print-stations-heading" className="text-base font-semibold text-ink-900">Print stations</h2>
          <p className="text-sm text-ink-600">Counter PCs that print this outlet&apos;s bills and kitchen tickets on their own printer.</p>
        </div>
        <Button variant="primary" onClick={() => setAdding(true)} disabled={!outletId}><Icon name="plus" /> Add print station</Button>
      </div>
      <Card className="mb-3">
        <p className="text-xs text-ink-500">
          Each station gets a token, shown <strong>once</strong>. On the counter PC: <strong>RESTORA</strong> menu → <strong>Restaurant Mode…</strong> →
          cloud restaurant → paste the token. If a counter PC is lost or replaced, revoke its station here: it stops printing at once.
        </p>
      </Card>
      <DataTable label="Print stations" rows={rows} rowKey={(r) => r.id} loading={list.loading} error={list.error} onRetry={list.reload}
        empty="No print stations" emptyHint="Add one for each counter PC that prints."
        columns={[
          { key: "n", header: "Name", cell: (r) => <span className="font-medium text-ink-900">{r.name}</span> },
          { key: "s", header: "Last seen", cell: (r) => (r.lastSeenAt ? formatDateTime(r.lastSeenAt, outlet?.timezone) : "Not yet") },
          { key: "c", header: "Created", cell: (r) => formatDateTime(r.createdAt, outlet?.timezone) },
          { key: "st", header: "Status", cell: (r) => (r.revoked ? <Badge tone="bad">Revoked</Badge> : <Badge tone="ok">Active</Badge>) },
          {
            key: "o", header: "Offline billing", cell: (r) => {
              if (r.revoked) return <span className="text-ink-400">—</span>;
              const o = r.offline;
              if (!o?.enabled) return <span className="text-ink-500">Off{o?.series ? ` (series ${o.series})` : ""}</span>;
              return (
                <span className="flex flex-col gap-0.5">
                  <span><Badge tone="ok">On</Badge> <span className="font-medium text-ink-900">Series {o.series}</span></span>
                  {o.offlineSince ? <span className="text-xs font-medium text-warn-700">Offline since {formatDateTime(o.offlineSince, outlet?.timezone)}</span> : null}
                  {o.pending > 0 ? <span className="text-xs text-warn-700">{o.pending} bill(s) not sent yet</span> : null}
                </span>
              );
            },
          },
          {
            key: "a", header: "", cell: (r) => !r.revoked ? (
              <div className="flex justify-end gap-2">
                {r.offline?.series && (r.offline.pending > 0 || r.offline.offlineSince) ? (
                  <Button size="sm" variant="ghost" onClick={() => { setSkipping(r); setSkipNumber(""); setSkipReason(""); }}>Record invoice number as cancelled</Button>
                ) : null}
                {r.offline?.enabled ? (
                  <ActionButton size="sm" variant="secondary" action={() => api(`${PRINT_STATIONS_PATH}/${r.id}/offline`, { method: "POST", body: { enabled: false } })}
                    confirm={{ title: `Turn off offline billing on ${r.name}?`, message: `This counter stops billing when the internet is down. Its series ${r.offline.series ?? ""} is kept for later.`, confirmLabel: "Turn off" }}
                    success="Offline billing turned off" onDone={list.reload}>Turn off offline</ActionButton>
                ) : (
                  <ActionButton size="sm" variant="secondary" action={() => api(`${PRINT_STATIONS_PATH}/${r.id}/offline`, { method: "POST", body: { enabled: true } })}
                    confirm={{ title: `Turn on offline billing on ${r.name}?`, message: `When the internet is down, this counter keeps billing and sends the bills when it is back. Its offline bills get their own invoice series${r.offline?.series ? ` (${r.offline.series})` : ", e.g. CT1/2627/00001"}.`, confirmLabel: "Turn on" }}
                    success="Offline billing turned on" onDone={list.reload}>Turn on offline</ActionButton>
                )}
                <ActionButton size="sm" variant="danger" action={() => api(`${PRINT_STATIONS_PATH}/${r.id}/revoke`, { method: "POST", body: {} })}
                  confirm={{ title: `Revoke ${r.name}?`, message: "That counter PC stops printing at once. To print from it again, add a new station and paste the new token there.", danger: true, confirmLabel: "Revoke" }}
                  success="Print station revoked" onDone={list.reload}>Revoke</ActionButton>
              </div>
            ) : null,
          },
        ]} />
      <FormDialog
        open={skipping !== null}
        onClose={() => setSkipping(null)}
        title={`Record an invoice number of ${skipping?.name ?? ""} as cancelled`}
        description="Use this only when RESTORA cloud refused one of this counter's offline bills and it cannot be fixed. That number is then recorded as cancelled, with your reason, and the counter's later bills can be sent. You will be asked for your password."
        submitLabel="Record as cancelled"
        size="sm"
        onSubmit={() => api(`${PRINT_STATIONS_PATH}/${skipping!.id}/skip-invoice`, { method: "POST", body: { number: skipNumber.trim().toUpperCase(), reason: skipReason.trim() } })}
        onDone={() => { setSkipping(null); list.reload(); }}
      >
        <Field label="Invoice number" name="skipNumber" required hint={`As shown in the counter's notice, e.g. ${skipping?.offline?.series ?? "CT1"}/2627/00012`}>
          <Input name="skipNumber" value={skipNumber} onChange={(e) => setSkipNumber(e.target.value)} maxLength={16} required />
        </Field>
        <Field label="Reason" name="skipReason" required hint="At least 10 characters; kept in the audit log">
          <Input name="skipReason" value={skipReason} onChange={(e) => setSkipReason(e.target.value)} maxLength={500} required />
        </Field>
      </FormDialog>
      <FormDialog
        open={adding}
        onClose={() => { setAdding(false); setName(""); }}
        title="Add a print station"
        description="For one counter PC of this outlet. You will be asked for your password; the token is shown once."
        submitLabel="Create"
        size="sm"
        onSubmit={() => api<{ station: PrintStationRow; token: string }>(PRINT_STATIONS_PATH, { method: "POST", body: { outletId, name: name.trim() } })}
        onDone={(r) => { setAdding(false); setName(""); setCopied(false); setCreated({ name: r.station.name, token: r.token }); list.reload(); }}
      >
        <Field label="Station name" name="name" required hint="Where the PC stands, e.g. “Counter till”">
          <Input name="name" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} required autoFocus />
        </Field>
      </FormDialog>
      <Dialog
        open={created !== null}
        onClose={() => setCreated(null)}
        title={`Token for ${created?.name ?? ""}`}
        description="Copy it now and paste it on that counter PC. It cannot be shown again; if it is lost, revoke this station and add a new one."
        size="sm"
        footer={<Button variant="primary" onClick={() => setCreated(null)}>Done, I have copied it</Button>}
      >
        <div className="space-y-3">
          <code aria-label="Print station token" className="block break-all rounded-md bg-ink-100 p-3 font-mono text-sm text-ink-900">{created?.token}</code>
          <Button onClick={() => { if (created) void navigator.clipboard?.writeText(created.token).then(() => setCopied(true), () => setCopied(false)); }}>
            <Icon name="check" /> {copied ? "Copied" : "Copy token"}
          </Button>
        </div>
      </Dialog>
    </section>
  );
}
