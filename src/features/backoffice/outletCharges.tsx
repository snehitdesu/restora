"use client";

/**
 * An outlet's service, packaging and delivery charges (services/orderCharges.ts), set by the Owner or an Admin from
 * Settings → Outlets → Charges. Service charge is offered to the cashier but never added by itself; packaging and
 * delivery can be added automatically to the order types chosen. The GST rate and SAC are the owner's to confirm with
 * the CA (5% and 996331 until then).
 */
import { useState } from "react";
import { api } from "@/lib/api/client";
import { useQuery } from "@/lib/hooks/useApi";
import { Checkbox, Field, FormDialog, Input, Select } from "@/components/ui/Form";
import { LoadingState, ErrorState } from "@/components/ui/States";

type Kind = "SERVICE" | "PACKAGING" | "DELIVERY";
type Channel = "DINE_IN" | "TAKEAWAY" | "DELIVERY";
export type OutletChargeView = { id: string; kind: Kind; label: string; mode: "PERCENT" | "FIXED"; value: string; taxPct: string; hsnSac: string | null; channels: Channel[]; auto: boolean; active: boolean };
type Draft = { enabled: boolean; existed: boolean; label: string; mode: "PERCENT" | "FIXED"; value: string; taxPct: string; hsnSac: string; channels: Channel[]; auto: boolean };

const KINDS: Array<{ kind: Kind; title: string; help: string; defaults: Omit<Draft, "enabled" | "existed"> }> = [
  {
    kind: "SERVICE", title: "Service charge",
    help: "Offered to the cashier, never added by itself: by law a guest pays it only if they agree. The cashier adds it with Charges on the bill.",
    defaults: { label: "Service charge", mode: "PERCENT", value: "5", taxPct: "5", hsnSac: "", channels: ["DINE_IN"], auto: false },
  },
  {
    kind: "PACKAGING", title: "Packaging charge",
    help: "For takeaway and delivery boxes. Can be added to every bill of the chosen order types; the cashier can take it off.",
    defaults: { label: "Packaging charge", mode: "FIXED", value: "20", taxPct: "5", hsnSac: "", channels: ["TAKEAWAY", "DELIVERY"], auto: true },
  },
  {
    kind: "DELIVERY", title: "Delivery charge",
    help: "For your own deliveries (not Zomato or Swiggy, who bill their own). Can be added to every delivery bill.",
    defaults: { label: "Delivery charge", mode: "FIXED", value: "30", taxPct: "5", hsnSac: "", channels: ["DELIVERY"], auto: true },
  },
];
const CHANNELS: Array<{ value: Channel; label: string }> = [{ value: "DINE_IN", label: "Dine in" }, { value: "TAKEAWAY", label: "Takeaway" }, { value: "DELIVERY", label: "Delivery" }];

function draftsOf(rows: OutletChargeView[]): Record<Kind, Draft> {
  const out = {} as Record<Kind, Draft>;
  for (const k of KINDS) {
    const r = rows.find((x) => x.kind === k.kind);
    out[k.kind] = r
      ? { enabled: r.active, existed: true, label: r.label, mode: r.mode, value: String(Number(r.value)), taxPct: String(Number(r.taxPct)), hsnSac: r.hsnSac ?? "", channels: r.channels, auto: r.auto }
      : { enabled: false, existed: false, ...k.defaults };
  }
  return out;
}

export function OutletChargesDialog({ outlet, onClose }: { outlet: { id: string; name: string }; onClose: () => void }) {
  const q = useQuery<OutletChargeView[]>(`/api/master/outlets/${outlet.id}/charges`);
  return q.loading ? (
    <FormDialog open onClose={onClose} title={`Charges at ${outlet.name}`} onSubmit={async () => undefined}><LoadingState /></FormDialog>
  ) : q.error ? (
    <FormDialog open onClose={onClose} title={`Charges at ${outlet.name}`} onSubmit={async () => undefined}><ErrorState error={q.error} onRetry={q.reload} /></FormDialog>
  ) : (
    <ChargesForm outlet={outlet} rows={q.data ?? []} onClose={onClose} />
  );
}

function ChargesForm({ outlet, rows, onClose }: { outlet: { id: string; name: string }; rows: OutletChargeView[]; onClose: () => void }) {
  const [d, setD] = useState(() => draftsOf(rows));
  const set = (kind: Kind, patch: Partial<Draft>) => setD((x) => ({ ...x, [kind]: { ...x[kind], ...patch } }));
  const save = async () => {
    // Every kind that is on, or was set before (turning one off keeps its settings for later).
    for (const k of KINDS) {
      const x = d[k.kind];
      if (!x.enabled && !x.existed) continue;
      await api(`/api/master/outlets/${outlet.id}/charges`, {
        method: "POST",
        body: { kind: k.kind, label: x.label.trim() || k.defaults.label, mode: x.mode, value: Number(x.value), taxPct: Number(x.taxPct), hsnSac: x.hsnSac.trim(), channels: x.channels, auto: k.kind === "SERVICE" ? false : x.auto, active: x.enabled },
      });
    }
  };
  return (
    <FormDialog open onClose={onClose} title={`Charges at ${outlet.name}`} size="lg" submitLabel="Save charges" onSubmit={save} onDone={onClose}
      description="Charges are added after the discount and before tax, and print on the bill and the tax invoice. The GST rate starts at 5% (the restaurant rate): confirm it with your CA.">
      <div className="flex flex-col gap-4">
        {KINDS.map((k) => {
          const x = d[k.kind];
          return (
            <fieldset key={k.kind} className="rounded-lg border border-ink-200 p-3">
              <legend className="px-1 text-sm font-semibold text-ink-900">{k.title}</legend>
              <Checkbox name={`${k.kind}-on`} label={`Use a ${k.title.toLowerCase()} at this outlet`} checked={x.enabled} onChange={(v) => set(k.kind, { enabled: v })} />
              <p className="mt-1 text-xs text-ink-600">{k.help}</p>
              {x.enabled && (
                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  <Field label="Name on the bill" name={`${k.kind}-label`}><Input value={x.label} maxLength={40} onChange={(e) => set(k.kind, { label: e.target.value })} /></Field>
                  <Field label="Charged as" name={`${k.kind}-mode`}>
                    <Select value={x.mode} onChange={(e) => set(k.kind, { mode: e.target.value as Draft["mode"] })}>
                      <option value="PERCENT">A percentage of the dishes</option>
                      <option value="FIXED">A fixed amount per bill (₹)</option>
                    </Select>
                  </Field>
                  <Field label={x.mode === "PERCENT" ? "Percentage (at most 25)" : "Amount per bill (₹)"} name={`${k.kind}-value`} required>
                    <Input type="number" inputMode="decimal" min="0.01" step="0.01" max={x.mode === "PERCENT" ? 25 : 100000} value={x.value} onChange={(e) => set(k.kind, { value: e.target.value })} required />
                  </Field>
                  <Field label="GST rate (%)" name={`${k.kind}-tax`} hint="Confirm with your CA">
                    <Input type="number" inputMode="decimal" min="0" max="28" step="0.01" value={x.taxPct} onChange={(e) => set(k.kind, { taxPct: e.target.value })} />
                  </Field>
                  <Field label="SAC code" name={`${k.kind}-sac`} hint="Leave empty for 996331 (restaurant service)">
                    <Input inputMode="numeric" pattern="[0-9]{4,8}" maxLength={8} value={x.hsnSac} onChange={(e) => set(k.kind, { hsnSac: e.target.value })} />
                  </Field>
                  <div className="flex flex-col gap-1">
                    <span className="text-sm font-medium text-ink-700">Order types</span>
                    <div className="flex flex-wrap gap-3">
                      {CHANNELS.map((c) => (
                        <Checkbox key={c.value} name={`${k.kind}-${c.value}`} label={c.label} checked={x.channels.includes(c.value)}
                          onChange={(v) => set(k.kind, { channels: v ? [...x.channels, c.value] : x.channels.filter((y) => y !== c.value) })} />
                      ))}
                    </div>
                  </div>
                  {k.kind !== "SERVICE" && (
                    <div className="sm:col-span-2">
                      <Checkbox name={`${k.kind}-auto`} label="Add it to every bill of these order types (the cashier can take it off)" checked={x.auto} onChange={(v) => set(k.kind, { auto: v })} />
                    </div>
                  )}
                </div>
              )}
            </fieldset>
          );
        })}
      </div>
    </FormDialog>
  );
}
