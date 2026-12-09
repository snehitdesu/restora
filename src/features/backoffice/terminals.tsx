"use client";

/**
 * Settings → Terminals (docs/staff-pin-login.md): the tills of this outlet on which staff may take over with a PIN.
 * Enrolling is done FROM the device itself (the browser receives a long-lived httpOnly cookie; only a hash is
 * stored) and needs a fresh `settings.manage` password step-up (`api()` prompts). Revoking a terminal is the
 * lost-device procedure: it ends every PIN session opened from it. The server enforces all of it.
 */
import { useEffect, useState } from "react";
import { api } from "@/lib/api/client";
import { useQuery } from "@/lib/hooks/useApi";
import { useShell } from "@/lib/shellContext";
import { formatDateTime } from "@/lib/format";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { Badge } from "@/components/ui/Badge";
import { Field, FormDialog, Input } from "@/components/ui/Form";
import { DataTable } from "@/components/ui/Table";
import { Card, PageHeader } from "@/components/ui/Page";
import { ActionButton } from "@/components/ui/Confirm";
import { PrintStationsSection } from "./printStations";

export type TerminalRow = { id: string; outletId: string; name: string; enrolledById: string; lastSeenAt: string | null; revokedAt: string | null; createdAt: string };

export function TerminalsScreen() {
  const { outletId, can } = useShell();
  const list = useQuery<TerminalRow[]>(outletId ? "/api/auth/pin/terminals" : null, { outletId: outletId ?? undefined });
  const [thisDevice, setThisDevice] = useState<{ id: string; name: string; outletId: string } | null | undefined>(undefined);
  const [enrolling, setEnrolling] = useState(false);
  const [name, setName] = useState("");
  const manage = can("outlet.manage");

  const whoAmI = () => api<{ terminal: { id: string; name: string; outletId: string } | null }>("/api/auth/pin/terminal").then((r) => setThisDevice(r.terminal)).catch(() => setThisDevice(null));
  useEffect(() => { void whoAmI(); }, []);

  const rows = list.data ?? [];
  const mine = thisDevice && rows.find((t) => t.id === thisDevice.id && !t.revokedAt);
  return (
    <>
      <PageHeader title="Terminals" subtitle="Tills where staff take over with their PIN"
        actions={manage && <Button variant="primary" onClick={() => setEnrolling(true)} disabled={!outletId}><Icon name="plus" /> Enrol this device</Button>} />
      <Card className="mb-4">
        <p className="text-sm text-ink-700">
          {thisDevice === undefined ? "Checking this device…"
            : mine ? <>This browser is the terminal <span className="font-medium">{mine.name}</span>. Staff of this outlet with a PIN can take over at <code className="rounded bg-ink-100 px-1">/lock</code> or with the Lock button on the POS.</>
            : thisDevice ? <>This browser is enrolled as <span className="font-medium">{thisDevice.name}</span>{thisDevice.outletId !== outletId && " at another outlet"}.</>
            : "This browser is not a terminal. Staff here sign in with their password; a PIN alone never works on an un-enrolled device."}
        </p>
        <p className="mt-2 text-xs text-ink-500">Enrol only devices the restaurant controls (the counter till, the kitchen screen). A personal phone or laptop should keep using passwords. If a terminal is lost or stolen, revoke it here: every PIN session opened from it ends at once.</p>
      </Card>
      <DataTable label="Terminals" rows={rows} rowKey={(t) => t.id} loading={list.loading} error={list.error} onRetry={list.reload} empty="No terminals enrolled at this outlet" emptyHint="On the till itself, open this page and choose “Enrol this device”."
        columns={[
          { key: "n", header: "Name", cell: (t) => <span><span className="font-medium text-ink-900">{t.name}</span>{thisDevice?.id === t.id && <Badge className="ml-2">This device</Badge>}</span> },
          { key: "s", header: "Last used", cell: (t) => (t.lastSeenAt ? formatDateTime(t.lastSeenAt) : "Never") },
          { key: "c", header: "Enrolled", cell: (t) => formatDateTime(t.createdAt) },
          { key: "st", header: "Status", cell: (t) => (t.revokedAt ? <Badge tone="bad">Revoked {formatDateTime(t.revokedAt)}</Badge> : <Badge tone="ok">Active</Badge>) },
          {
            key: "a", header: "", cell: (t) => manage && !t.revokedAt ? (
              <div className="flex justify-end">
                <ActionButton size="sm" variant="danger" action={() => api(`/api/auth/pin/terminals/${t.id}/revoke`, { method: "POST", body: {} })}
                  confirm={{ title: `Revoke ${t.name}?`, message: "Nobody can take over this device by PIN any more, and every PIN session opened from it ends now. Use this when a till is lost, stolen or replaced. To use it again, enrol it afresh.", danger: true, confirmLabel: "Revoke" }}
                  success="Terminal revoked" onDone={() => { list.reload(); void whoAmI(); }}>Revoke</ActionButton>
              </div>
            ) : null,
          },
        ]} />
      <PrintStationsSection />
      <FormDialog
        open={enrolling}
        onClose={() => { setEnrolling(false); setName(""); }}
        title="Enrol this device as a terminal"
        description="This browser becomes a till of the selected outlet for a year: staff of the outlet can take over on it with their PIN. You will be asked for your password."
        submitLabel="Enrol"
        size="sm"
        onSubmit={() => api<{ terminal: TerminalRow }>("/api/auth/pin/terminals", { method: "POST", body: { outletId, name: name.trim() } })}
        onDone={() => { setEnrolling(false); setName(""); list.reload(); void whoAmI(); }}
      >
        <Field label="Terminal name" name="name" required hint="Where it stands, e.g. “Counter till” or “Bar”">
          <Input name="name" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} required autoFocus />
        </Field>
      </FormDialog>
    </>
  );
}
