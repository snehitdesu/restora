"use client";

/**
 * Bill and receipt templates (V6 increment 8; docs/v6/RECEIPT_TEMPLATE_SPECIFICATION.md). One template per format
 * (58 mm, 80 mm, A4) at the selected outlet. The preview is drawn by the same functions that print (receiptDoc ->
 * docToHtml / a4ReceiptHtml), from a sample bill, inside a sandboxed frame with scripts disabled. Saving creates a new
 * version (password confirmation); earlier versions stay, and invoices already issued keep printing with theirs.
 */
import { useEffect, useMemo, useState } from "react";
import { api } from "@/lib/api/client";
import { useQuery } from "@/lib/hooks/useApi";
import { useQueryState } from "@/lib/hooks/useQueryState";
import { useShell } from "@/lib/shellContext";
import { formatDateTime } from "@/lib/format";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card, PageHeader, Tabs } from "@/components/ui/Page";
import { DataTable } from "@/components/ui/Table";
import { Checkbox, Field, FormAlert, Input, Textarea, formError } from "@/components/ui/Form";
import { ErrorState, LoadingState } from "@/components/ui/States";
import { useToast } from "@/components/ui/Toast";
import { receiptDoc, stamp } from "@/integrations/printer/escpos";
import { docToHtml } from "@/integrations/printer/html";
import { a4ReceiptHtml } from "@/integrations/printer/a4";
import { DEFAULT_RECEIPT_TEMPLATE, type ReceiptFormat, type ReceiptTemplateConfig } from "@/domain/receiptTemplate";
import type { Bill } from "@/server/services/bill";

type TemplateView = { format: ReceiptFormat; version: number | null; versionId: string | null; config: ReceiptTemplateConfig; isDefault: boolean };
type VersionRow = { id: string; version: number; active: boolean; createdAt: string; config: ReceiptTemplateConfig };

const FORMATS: Array<{ value: ReceiptFormat; label: string; chars: number; paper: number }> = [
  { value: "80", label: "80 mm roll", chars: 42, paper: 80 },
  { value: "58", label: "58 mm roll", chars: 32, paper: 58 },
  { value: "A4", label: "A4 page", chars: 64, paper: 80 },
];

const TOGGLES: Array<{ key: keyof ReceiptTemplateConfig; label: string }> = [
  { key: "showAddress", label: "Outlet address (always printed on a tax invoice)" },
  { key: "showPhone", label: "Outlet phone" },
  { key: "showToken", label: "Order token" },
  { key: "showTable", label: "Table / order type" },
  { key: "showModifiers", label: "Modifiers under each item" },
  { key: "showNotes", label: "Item notes" },
  { key: "paymentLines", label: "Payment lines (Paid CASH …)" },
];

/** A synthetic bill for the preview (no real customer, no real order). */
function sampleBill(name: string, outletName: string): Bill {
  return {
    kind: "RECEIPT", billNo: "SAMPLE", orderId: "sample", token: "T12",
    restaurant: { name, outletName, address: "Outlet address as saved in Outlets", phone: "+91 90000 00000", timezone: "Asia/Kolkata", currency: "INR" },
    table: "T4", channel: "DINE_IN", source: "POS", covers: 2, orderStatus: "PAID", fulfilment: "SERVED" as Bill["fulfilment"],
    createdAt: new Date().toISOString(), paidAt: new Date().toISOString(),
    lines: [
      { name: "Masala Dosa", qty: "2", unitPrice: "120", modifiers: [{ name: "Extra ghee", priceDelta: "15" }], discount: "0", taxPct: "5", lineTotal: "270", notes: "less spicy" },
      { name: "Filter Coffee", qty: "2", unitPrice: "40", modifiers: [], discount: "0", taxPct: "5", lineTotal: "80", notes: null },
    ],
    subtotal: "350", discount: "0", taxes: [{ ratePct: "5", taxable: "350", amount: "17.50" }], tax: "17.50", total: "367.50",
    payments: [{ method: "CASH", status: "SUCCESS", amount: "367.50", at: new Date().toISOString() }],
    refunds: [], paid: "367.50", refunded: "0", balanceDue: "0", paymentStatus: "PAID" as Bill["paymentStatus"], invoice: null, creditNotes: [],
  } as Bill;
}

const toLines = (s: string) => s.split("\n").map((l) => l.trim()).filter(Boolean);

export function ReceiptTemplatesScreen() {
  const { outletId, outlet } = useShell();
  const toast = useToast();
  const [format, setFormat] = useQueryState<ReceiptFormat>("paper", "80", ["80", "58", "A4"]);
  const list = useQuery<TemplateView[]>(outletId ? "/api/print/templates" : null, { outletId: outletId ?? undefined });
  const versions = useQuery<VersionRow[]>(outletId ? "/api/print/templates/versions" : null, { outletId: outletId ?? undefined, format });
  const current = list.data?.find((t) => t.format === format);
  const [config, setConfig] = useState<ReceiptTemplateConfig>(DEFAULT_RECEIPT_TEMPLATE);
  const [header, setHeader] = useState("");
  const [footer, setFooter] = useState("Thank you!");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!current) return;
    setConfig(current.config);
    setHeader(current.config.headerLines.join("\n"));
    setFooter(current.config.footerLines.join("\n"));
    setError(null);
  }, [current]);

  const draft: ReceiptTemplateConfig = { ...config, headerLines: toLines(header), footerLines: toLines(footer) };
  const spec = FORMATS.find((f) => f.value === format)!;
  const preview = useMemo(() => {
    const bill = sampleBill(outlet?.name ?? "Your restaurant", outlet?.name ?? "Outlet");
    const at = stamp(new Date(), outlet?.timezone ?? "Asia/Kolkata");
    try {
      if (format === "A4") return a4ReceiptHtml(bill, { at, template: draft });
      return docToHtml(receiptDoc(bill, spec.chars, { at, template: draft }), { paperWidthMm: spec.paper, chars: spec.chars, title: "Preview", solid: true });
    } catch {
      return "";
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [format, header, footer, JSON.stringify(config), outlet?.name]);

  async function save() {
    if (!outletId) return;
    setSaving(true);
    setError(null);
    try {
      const saved = await api<TemplateView>("/api/print/templates", { method: "POST", body: { outletId, format, config: draft } });
      toast.show(`Template saved as version ${saved.version}`, "ok");
      list.reload();
      versions.reload();
    } catch (e) {
      setError(formError(e));
    } finally {
      setSaving(false);
    }
  }

  if (list.loading && !list.data) return <LoadingState />;
  if (list.error) return <ErrorState error={list.error} onRetry={list.reload} />;

  return (
    <>
      <PageHeader title="Receipt templates" subtitle="What bills and receipts show, per paper size. Amounts, tax and totals are never changed by a template." />
      <Tabs label="Paper size" value={format} onChange={setFormat} options={FORMATS.map((f) => ({ value: f.value, label: f.label }))} />
      <div className="grid gap-4 xl:grid-cols-2">
        <Card title={current?.isDefault ? "Default template" : `Version ${current?.version ?? "—"}`} actions={current?.isDefault ? <Badge tone="neutral">Default</Badge> : <Badge tone="info">Active</Badge>}>
          <div className="space-y-3">
            <Field label="Header lines" name="headerLines" hint="Up to 4 lines, 48 characters each, printed under the outlet name">
              <Textarea rows={3} value={header} onChange={(e) => setHeader(e.target.value)} />
            </Field>
            <div className="grid gap-2">
              {TOGGLES.map((t) => (
                <Checkbox key={t.key} label={t.label} checked={Boolean(config[t.key])} onChange={(v) => setConfig((c) => ({ ...c, [t.key]: v }))} />
              ))}
            </div>
            <Field label="Footer lines" name="footerLines" hint="Up to 4 lines, 64 characters each">
              <Textarea rows={3} value={footer} onChange={(e) => setFooter(e.target.value)} />
            </Field>
            {format !== "A4" && (
              <fieldset className="rounded-md border border-ink-200 p-3">
                <legend className="px-1 text-sm font-medium text-ink-700">Join us on WhatsApp</legend>
                <p className="mb-2 text-xs text-ink-600">
                  Prints a QR code on the bill. A guest who scans it gets a chat with your WhatsApp with &quot;please send me your offers&quot; already
                  typed. When their message arrives, add them under Customers &gt; Campaigns &gt; Guest messaged us. Not printed on a bill that already
                  has the UPI &quot;Scan to pay&quot; code.
                </p>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Your WhatsApp number" name="whatsappNumber" hint="With the country code, e.g. +91 98765 43210. Leave empty for no QR code.">
                    <Input inputMode="tel" maxLength={40} value={config.whatsappNumber} onChange={(e) => setConfig((c) => ({ ...c, whatsappNumber: e.target.value }))} />
                  </Field>
                  <Field label="Words under the QR code" name="whatsappCaption" hint="Up to 32 characters">
                    <Input maxLength={32} value={config.whatsappCaption} onChange={(e) => setConfig((c) => ({ ...c, whatsappCaption: e.target.value }))} />
                  </Field>
                </div>
              </fieldset>
            )}
            <p className="text-xs text-ink-600">The seller name, GSTIN, invoice number, items, tax lines and total of a tax invoice are always printed.</p>
            <FormAlert message={error} />
            <Button variant="primary" onClick={save} loading={saving}>Save as new version</Button>
          </div>
        </Card>
        <Card title="Preview" bodyClassName="p-2">
          <iframe title="Receipt preview" sandbox="" srcDoc={preview} className="h-[560px] w-full rounded border border-ink-200 bg-white" />
        </Card>
      </div>
      <Card title="Versions" className="mt-4">
        <DataTable label="Template versions" rows={versions.data ?? []} rowKey={(v) => v.id} loading={versions.loading} error={versions.error} onRetry={versions.reload} empty="No saved versions: the default template is in use"
          columns={[
            { key: "v", header: "Version", cell: (v) => v.version },
            { key: "a", header: "", cell: (v) => (v.active ? <Badge tone="info">Active</Badge> : null) },
            { key: "d", header: "Saved", cell: (v) => formatDateTime(v.createdAt, outlet?.timezone) },
            { key: "h", header: "Header", cell: (v) => v.config.headerLines.join(" · ") || "—" },
            { key: "f", header: "Footer", cell: (v) => v.config.footerLines.join(" · ") || "—" },
          ]} />
      </Card>
    </>
  );
}
