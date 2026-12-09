"use client";

/**
 * Integration management (Phase 7): provider connections with their REAL mode
 * (MOCK / SANDBOX / LIVE), health and test, the outbound outbox (customer
 * messages, aggregator status) with retry, accounting export, the audit
 * history — and printers / cash drawer per outlet. Secrets are write-only:
 * the forms send them, nothing ever displays them (the API never returns them).
 */
import { useCallback, useEffect, useState } from "react";
import { Dialog } from "@/components/ui/Dialog";
import { api, describeError } from "@/lib/api/client";
import { useQuery } from "@/lib/hooks/useApi";
import { useShell } from "@/lib/shellContext";
import { formatDateTime, formatMoney, humanize, isoDay } from "@/lib/format";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { Card, PageHeader, Tabs } from "@/components/ui/Page";
import { DataTable } from "@/components/ui/Table";
import { ActionButton } from "@/components/ui/Confirm";
import { Checkbox, Field, FormAlert, FormDialog, Input, Select, Textarea, formError, opt } from "@/components/ui/Form";
import { ErrorState, LoadingState } from "@/components/ui/States";
import { useToast } from "@/components/ui/Toast";
import { AccountingMappingCard, AccountingSyncCard, SheetsPanel } from "@/features/backoffice/integrationsSync";
import { razorpayReadiness, type RazorpayReadinessInput } from "@/features/backoffice/razorpayReadiness";
import type { Feature } from "@/lib/edition";

type Mode = "MOCK" | "SANDBOX" | "LIVE" | "UNAVAILABLE";
type Connection = { id: string; kind: string; provider: string; outletId: string | null; externalRef: string | null; status: string; mode: Mode; declaredMode: string; configured: boolean; hasWebhookSecret: boolean; hasCredentials: boolean; config: Record<string, unknown> | null; lastCheckedAt: string | null; lastSuccessAt: string | null; lastFailureAt: string | null; lastError: string | null };
type Overview = { connections: Connection[]; deployment: { payment: { provider: string; mode: Mode; configured: boolean; note?: string }; mockProvidersAllowed: boolean } };
type Delivery = { id: string; kind: string; provider: string; mode: string; target: string | null; status: string; attempts: number; maxAttempts: number; lastError: string | null; sourceType: string | null; sourceId: string | null; createdAt: string; sentAt: string | null };
type AuditRow = { id: string; action: string; entityType: string; entityId: string; createdAt: string; after: string | null };

export const MODE_TONE: Record<Mode, "neutral" | "warn" | "ok" | "bad"> = { MOCK: "neutral", SANDBOX: "warn", LIVE: "ok", UNAVAILABLE: "bad" };
export function ModeBadge({ mode }: { mode: Mode | string }) {
  return <Badge tone={MODE_TONE[mode as Mode] ?? "neutral"}>{mode}</Badge>;
}

// PAYMENT: razorpay is the restaurant's own Razorpay account (its keys, account id and webhook secret); sbi_upi is the
// direct-bank UPI collection (adapter not implemented yet); upi_emulator / mock are test adapters.
const PROVIDERS: Record<string, string[]> = { PAYMENT: ["sbi_upi", "razorpay", "upi_emulator", "mock"], AGGREGATOR: ["zomato", "swiggy", "mock"], POS: ["petpooja", "mock"], MESSAGING: ["smtp", "resend", "whatsapp_cloud", "twilio", "mock"], ACCOUNTING: ["generic", "tally", "zoho", "tally_gateway", "zoho_books"], SHEETS: ["google_sheets", "mock"] };
/** How a provider is named in the form and the list (the stored value stays the provider id). */
const PROVIDER_LABEL: Record<string, string> = { smtp: "E-mail: Gmail / SMTP", resend: "E-mail: Resend", twilio: "SMS / WhatsApp: Twilio", whatsapp_cloud: "WhatsApp: Meta Cloud API" };
const providerLabel = (p: string) => PROVIDER_LABEL[p] ?? p;
const EMAIL_PROVIDERS = new Set(["smtp", "resend"]);
/** Mailbox presets (server, port); the owner can still edit them. */
const SMTP_PRESET: Record<string, { host: string; port: number; help: string }> = {
  gmail: { host: "smtp.gmail.com", port: 465, help: "Use a Google App password (Google Account > Security > 2-Step Verification > App passwords), not your normal password." },
  outlook: { host: "smtp.office365.com", port: 587, help: "Use your Microsoft 365 mailbox password, or an app password if your organisation requires one." },
  zoho: { host: "smtp.zoho.in", port: 465, help: "Use a Zoho app-specific password if two-factor sign-in is on." },
  other: { host: "", port: 587, help: "Your mail provider's SMTP server, port and login." },
};
/** Connection types that belong to a deferred feature (lib/edition.ts): not offered where the edition does not serve it. */
const KIND_FEATURE: Partial<Record<string, Feature>> = { PAYMENT: "onlinePayments", AGGREGATOR: "aggregators", POS: "aggregators" };

/**
 * Send a real test e-mail (the only proof mail actually leaves). Says what happened, including the mail server's
 * reason when it refuses (e.g. a Gmail login without an App password).
 */
function TestEmailButton({ connectionId, onDone }: { connectionId: string; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const send = async () => {
    setBusy(true);
    setResult(null);
    try {
      const r = await api<{ ok: boolean; error: string | null; target: string }>(`/api/integrations/${connectionId}/test-email`, { method: "POST", body: { to: to.trim() } });
      setResult(r.ok ? { ok: true, text: `Sent to ${r.target}. Check that inbox (and its spam folder).` } : { ok: false, text: `Not sent: ${r.error ?? "the mail server refused it"}` });
      onDone();
    } catch (e) {
      setResult({ ok: false, text: e instanceof Error ? e.message : "Not sent" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Button size="sm" onClick={() => { setOpen(true); setResult(null); }}>Send test e-mail</Button>
      {open && (
        <Dialog open onClose={() => setOpen(false)} title="Send a test e-mail" description="A short test message is sent through this connection right now."
          footer={<><Button onClick={() => setOpen(false)}>Close</Button><Button variant="primary" onClick={() => void send()} loading={busy} disabled={!to.trim()}>Send</Button></>}>
          <Field label="Send to" name="to" required><Input type="email" value={to} onChange={(e) => setTo(e.target.value)} placeholder="you@example.com" /></Field>
          {result && (
            <p role="status" data-testid="test-email-result" className={`mt-3 rounded-md border px-3 py-2 text-sm ${result.ok ? "border-ok-500 bg-ok-50 text-ok-700" : "border-bad-500 bg-bad-50 text-bad-700"}`}>{result.text}</p>
          )}
        </Dialog>
      )}
    </>
  );
}

/** Go-live checklist for a restaurant's own Razorpay account. Automatic items follow the form; manual items stay open until confirmed outside the app. */
function RazorpayChecklist({ input }: { input: RazorpayReadinessInput }) {
  const r = razorpayReadiness(input);
  return (
    <div className="sm:col-span-2 rounded-md border border-ink-200 p-3" data-testid="razorpay-readiness">
      <p className="mb-2 text-sm font-medium">Go-live checklist {r.automaticReady ? <Badge tone="ok">Details complete</Badge> : <Badge tone="warn">Details incomplete</Badge>}</p>
      <ul className="space-y-1 text-sm">
        {r.items.map((i) => (
          <li key={i.id} className="flex gap-2" data-done={i.done}>
            <span aria-hidden="true" className={i.done ? "text-ok-600" : "text-ink-400"}>{i.done ? "✓" : i.manual ? "○" : "✗"}</span>
            <span><span className="font-medium">{i.label}</span>{i.manual && <span className="text-ink-500"> (confirm yourself)</span>}<span className="block text-xs text-ink-500">{i.note}</span></span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ConnectionDialog({ open, onClose, onDone, initial }: { open: boolean; onClose: () => void; onDone: () => void; initial?: Connection }) {
  const { outlets, feature } = useShell();
  const kinds = Object.keys(PROVIDERS).filter((k) => k === initial?.kind || !KIND_FEATURE[k] || feature(KIND_FEATURE[k]!));
  const [kind, setKind] = useState(initial?.kind ?? "MESSAGING");
  const [provider, setProvider] = useState(initial?.provider ?? "smtp");
  const [outletId, setOutletId] = useState(initial?.outletId ?? "");
  const [externalRef, setExternalRef] = useState(initial?.externalRef ?? "");
  const [mode, setMode] = useState(initial?.declaredMode ?? "SANDBOX");
  const [status, setStatus] = useState(initial?.status ?? "CONNECTED");
  const [webhookSecret, setWebhookSecret] = useState("");
  const [accountSid, setAccountSid] = useState("");
  const [authToken, setAuthToken] = useState("");
  const [smsFrom, setSmsFrom] = useState("");
  const [whatsappFrom, setWhatsappFrom] = useState("");
  const [rzpKeyId, setRzpKeyId] = useState("");
  const [rzpKeySecret, setRzpKeySecret] = useState("");
  const tpl = (initial?.config?.templates ?? {}) as Record<string, boolean>;
  const [channel, setChannel] = useState(String(initial?.config?.channel ?? "SMS"));
  const [templates, setTemplates] = useState({ ORDER_CONFIRMED: Boolean(tpl.ORDER_CONFIRMED), ORDER_READY: Boolean(tpl.ORDER_READY), PAYMENT_RECEIVED: Boolean(tpl.PAYMENT_RECEIVED) });
  const cfg = (initial?.config ?? {}) as Record<string, string>;
  const [tallyUrl, setTallyUrl] = useState(cfg.gatewayUrl ?? "");
  const [tallyCompany, setTallyCompany] = useState(cfg.company ?? "");
  const [zohoOrg, setZohoOrg] = useState(cfg.organizationId ?? "");
  const [zohoDc, setZohoDc] = useState(cfg.dataCenter ?? "in");
  const [zohoClientId, setZohoClientId] = useState("");
  const [zohoClientSecret, setZohoClientSecret] = useState("");
  const [zohoRefresh, setZohoRefresh] = useState("");
  const [sheetId, setSheetId] = useState(cfg.spreadsheetId ?? "");
  // E-mail (Owner, 2026-11-19): Gmail / any SMTP mailbox, or Resend.
  const [emailBill, setEmailBill] = useState(Boolean((initial?.config as Record<string, unknown> | undefined)?.emailBill));
  const [smtpPreset, setSmtpPreset] = useState("gmail");
  const [smtpHost, setSmtpHost] = useState(SMTP_PRESET.gmail.host);
  const [smtpPort, setSmtpPort] = useState(String(SMTP_PRESET.gmail.port));
  const [smtpUser, setSmtpUser] = useState("");
  const [smtpPass, setSmtpPass] = useState("");
  const [mailFrom, setMailFrom] = useState("");
  const [mailReplyTo, setMailReplyTo] = useState("");
  const [resendKey, setResendKey] = useState("");
  // WhatsApp Cloud (roadmap G-35)
  const [waPhoneId, setWaPhoneId] = useState("");
  const [waToken, setWaToken] = useState("");
  const [waAppSecret, setWaAppSecret] = useState("");
  const [waVerify, setWaVerify] = useState("");
  const [waTemplate, setWaTemplate] = useState("");
  const [waLanguage, setWaLanguage] = useState("en");
  const [resendWebhook, setResendWebhook] = useState("");
  const [gEmail, setGEmail] = useState("");
  const [gKey, setGKey] = useState("");
  const webhookKind = ["PAYMENT", "AGGREGATOR", "POS"].includes(kind);
  const twilio = kind === "MESSAGING" && provider === "twilio";
  const smtp = kind === "MESSAGING" && provider === "smtp";
  const resend = kind === "MESSAGING" && provider === "resend";
  const whatsappCloud = kind === "MESSAGING" && provider === "whatsapp_cloud";
  const emailProvider = kind === "MESSAGING" && EMAIL_PROVIDERS.has(provider);
  const pickPreset = (p: string) => {
    setSmtpPreset(p);
    if (p !== "other") {
      setSmtpHost(SMTP_PRESET[p].host);
      setSmtpPort(String(SMTP_PRESET[p].port));
    }
  };
  const razorpay = kind === "PAYMENT" && provider === "razorpay";
  return (
    <FormDialog open={open} onClose={onClose} title={initial ? `Edit ${humanize(initial.kind)} · ${initial.provider}` : "Connect an integration"} size="lg" submitLabel="Save"
      description="Credentials and signing secrets are encrypted and write-only: leave them empty to keep the current ones. Saving asks for your password."
      onSubmit={() => api("/api/integrations", {
        method: "POST",
        body: {
          kind, provider, outletId: webhookKind && kind !== "PAYMENT" ? opt(outletId) : null, externalRef: webhookKind ? opt(externalRef) : null, mode, status,
          ...(webhookSecret ? { webhookSecret } : {}),
          ...(twilio && accountSid && authToken ? { credentials: { accountSid: accountSid.trim(), authToken: authToken.trim(), ...(opt(smsFrom) ? { smsFrom: opt(smsFrom) } : {}), ...(opt(whatsappFrom) ? { whatsappFrom: opt(whatsappFrom) } : {}) } } : {}),
          ...(smtp && smtpHost && smtpUser && smtpPass
            ? { credentials: { host: smtpHost.trim(), port: String(Number(smtpPort)), secure: String(Number(smtpPort) === 465), user: smtpUser.trim(), pass: smtpPass, from: (mailFrom.trim() || smtpUser.trim()), ...(opt(mailReplyTo) ? { replyTo: opt(mailReplyTo) } : {}) } }
            : {}),
          ...(resend && resendKey && mailFrom ? { credentials: { apiKey: resendKey.trim(), from: mailFrom.trim(), ...(opt(mailReplyTo) ? { replyTo: opt(mailReplyTo) } : {}), ...(opt(resendWebhook) ? { webhookSecret: opt(resendWebhook) } : {}) } } : {}),
          ...(razorpay && rzpKeyId && rzpKeySecret ? { credentials: { keyId: rzpKeyId.trim(), keySecret: rzpKeySecret.trim() } } : {}),
          ...(whatsappCloud && waPhoneId && waToken && waAppSecret && waVerify
            ? { credentials: { phoneNumberId: waPhoneId.trim(), accessToken: waToken.trim(), appSecret: waAppSecret.trim(), verifyToken: waVerify.trim(), ...(opt(waTemplate) ? { templateName: opt(waTemplate), templateLanguage: waLanguage.trim() || "en" } : {}) } }
            : {}),
          ...(kind === "MESSAGING" ? { config: emailProvider ? { emailBill } : { channel, templates } } : {}),
          ...(provider === "tally_gateway" ? { config: { gatewayUrl: tallyUrl.trim(), company: tallyCompany.trim() } } : {}),
          ...(provider === "zoho_books" ? { config: { organizationId: zohoOrg.trim(), dataCenter: zohoDc }, ...(zohoClientId && zohoClientSecret && zohoRefresh ? { credentials: { clientId: zohoClientId.trim(), clientSecret: zohoClientSecret.trim(), refreshToken: zohoRefresh.trim() } } : {}) } : {}),
          ...(kind === "SHEETS" && provider === "google_sheets" ? { config: { spreadsheetId: sheetId.trim() }, ...(gEmail && gKey ? { credentials: { clientEmail: gEmail.trim(), privateKey: gKey.trim() } } : {}) } : {}),
        },
      })}
      onDone={onDone}>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Type" name="kind" required><Select value={kind} disabled={Boolean(initial)} onChange={(e) => { setKind(e.target.value); setProvider(PROVIDERS[e.target.value][0]); }}>{kinds.map((k) => <option key={k} value={k}>{humanize(k)}</option>)}</Select></Field>
        <Field label="Provider" name="provider" required><Select value={provider} disabled={Boolean(initial)} onChange={(e) => setProvider(e.target.value)}>{PROVIDERS[kind].map((p) => <option key={p} value={p}>{providerLabel(p)}</option>)}</Select></Field>
        <Field label="Mode" name="mode" hint={provider === "mock" ? "Mock providers are always MOCK" : "Declare LIVE only for real production credentials"}><Select value={mode} onChange={(e) => setMode(e.target.value)} disabled={provider === "mock"}><option value="SANDBOX">Sandbox</option><option value="LIVE">Live</option></Select></Field>
      </div>
      {webhookKind && (
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Provider account / store id" name="externalRef" required hint="Webhooks are bound to your organization only through this id"><Input value={externalRef} onChange={(e) => setExternalRef(e.target.value)} maxLength={120} /></Field>
          {kind !== "PAYMENT" && <Field label="Outlet" name="outletId" required><Select value={outletId} onChange={(e) => setOutletId(e.target.value)}><option value="">Choose…</option>{outlets.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</Select></Field>}
          <Field label="Webhook signing secret" name="webhookSecret" hint={initial?.hasWebhookSecret ? "A secret is set (hidden)" : "Optional; at least 16 characters"}><Input type="password" autoComplete="off" value={webhookSecret} onChange={(e) => setWebhookSecret(e.target.value)} /></Field>
        </div>
      )}
      {razorpay && (
        <div className="grid gap-3 sm:grid-cols-2">
          <p className="sm:col-span-2 text-sm text-ink-500">This restaurant&apos;s own Razorpay account: guests&apos; payments settle into it directly. Account id above is the Razorpay account id (acc_…); the webhook secret is the one set on this account&apos;s Razorpay webhook. Use rzp_test_ keys with SANDBOX and rzp_live_ keys with LIVE.</p>
          <Field label="Razorpay key id" name="keyId" hint={initial?.hasCredentials ? "Keys are set (hidden) — fill both to replace" : "rzp_test_… or rzp_live_…"}><Input autoComplete="off" value={rzpKeyId} onChange={(e) => setRzpKeyId(e.target.value)} placeholder="rzp_test_…" /></Field>
          <Field label="Razorpay key secret" name="keySecret"><Input type="password" autoComplete="off" value={rzpKeySecret} onChange={(e) => setRzpKeySecret(e.target.value)} /></Field>
          <RazorpayChecklist input={{ mode: mode as "SANDBOX" | "LIVE", typedKeyId: rzpKeyId, typedKeySecret: rzpKeySecret, keysStored: Boolean(initial?.hasCredentials), accountId: externalRef, typedWebhookSecret: webhookSecret, webhookSecretStored: Boolean(initial?.hasWebhookSecret), lastSuccessAt: initial?.lastSuccessAt ?? null }} />
        </div>
      )}
      {twilio && (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Account SID" name="accountSid" hint={initial?.hasCredentials ? "Credentials are set (hidden) — fill both to replace" : undefined}><Input autoComplete="off" value={accountSid} onChange={(e) => setAccountSid(e.target.value)} placeholder="AC…" /></Field>
          <Field label="Auth token" name="authToken"><Input type="password" autoComplete="off" value={authToken} onChange={(e) => setAuthToken(e.target.value)} /></Field>
          <Field label="SMS sender (+E.164)" name="smsFrom"><Input value={smsFrom} onChange={(e) => setSmsFrom(e.target.value)} placeholder="+1…" /></Field>
          <Field label="WhatsApp sender (+E.164)" name="whatsappFrom"><Input value={whatsappFrom} onChange={(e) => setWhatsappFrom(e.target.value)} placeholder="+1…" /></Field>
        </div>
      )}
      {whatsappCloud && (
        <div className="space-y-2">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Phone number ID" name="phoneNumberId" hint={initial?.hasCredentials ? "Settings are saved (hidden) — fill all four to replace" : "Meta Business > WhatsApp > API setup"}><Input autoComplete="off" inputMode="numeric" value={waPhoneId} onChange={(e) => setWaPhoneId(e.target.value)} /></Field>
            <Field label="Access token" name="accessToken" hint="A permanent token of a system user"><Input type="password" autoComplete="off" value={waToken} onChange={(e) => setWaToken(e.target.value)} /></Field>
            <Field label="App secret" name="appSecret" hint="Signs the delivery receipts Meta sends"><Input type="password" autoComplete="off" value={waAppSecret} onChange={(e) => setWaAppSecret(e.target.value)} /></Field>
            <Field label="Webhook verify token" name="verifyToken" hint="Any long random text; type the same in Meta"><Input type="password" autoComplete="off" value={waVerify} onChange={(e) => setWaVerify(e.target.value)} /></Field>
            <Field label="Approved template name" name="templateName" hint="A UTILITY template whose body is one variable {{1}}. Without it, Meta only delivers to guests who wrote to you in the last 24 hours."><Input value={waTemplate} onChange={(e) => setWaTemplate(e.target.value)} placeholder="restora_update" /></Field>
            <Field label="Template language" name="templateLanguage"><Input value={waLanguage} onChange={(e) => setWaLanguage(e.target.value)} placeholder="en" /></Field>
          </div>
          <p className="text-xs text-ink-600">In Meta, set the callback URL to <span className="font-mono">{typeof window === "undefined" ? "" : window.location.origin}/api/webhooks/messaging/whatsapp_cloud</span> and subscribe to the &quot;messages&quot; field.</p>
        </div>
      )}
      {provider === "tally_gateway" && (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Tally gateway address" name="gatewayUrl" required hint="Must be one of the addresses the deployment allows (TALLY_GATEWAY_URLS)"><Input value={tallyUrl} onChange={(e) => setTallyUrl(e.target.value)} placeholder="http://192.168.1.20:9000" /></Field>
          <Field label="Company name in Tally" name="company" required><Input value={tallyCompany} onChange={(e) => setTallyCompany(e.target.value)} maxLength={120} /></Field>
        </div>
      )}
      {provider === "zoho_books" && (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Zoho organisation id" name="organizationId" required><Input value={zohoOrg} onChange={(e) => setZohoOrg(e.target.value)} inputMode="numeric" /></Field>
          <Field label="Data centre" name="dataCenter"><Select value={zohoDc} onChange={(e) => setZohoDc(e.target.value)}><option value="in">India (.in)</option><option value="com">US (.com)</option><option value="eu">Europe (.eu)</option><option value="au">Australia (.com.au)</option><option value="jp">Japan (.jp)</option></Select></Field>
          <Field label="Client id" name="clientId" hint={initial?.hasCredentials ? "Credentials are set (hidden): fill all three to replace" : undefined}><Input autoComplete="off" value={zohoClientId} onChange={(e) => setZohoClientId(e.target.value)} /></Field>
          <Field label="Client secret" name="clientSecret"><Input type="password" autoComplete="off" value={zohoClientSecret} onChange={(e) => setZohoClientSecret(e.target.value)} /></Field>
          <Field label="Refresh token" name="refreshToken" className="sm:col-span-2"><Input type="password" autoComplete="off" value={zohoRefresh} onChange={(e) => setZohoRefresh(e.target.value)} /></Field>
        </div>
      )}
      {kind === "SHEETS" && provider === "google_sheets" && (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Spreadsheet id" name="spreadsheetId" required hint="From its address: docs.google.com/spreadsheets/d/<id>"><Input value={sheetId} onChange={(e) => setSheetId(e.target.value)} /></Field>
          <Field label="Service account e-mail" name="clientEmail" hint={initial?.hasCredentials ? "Credentials are set (hidden): fill both to replace. Share the sheet with this account." : "Share the sheet with this account (Editor)"}><Input autoComplete="off" value={gEmail} onChange={(e) => setGEmail(e.target.value)} /></Field>
          <Field label="Service account private key" name="privateKey" className="sm:col-span-2"><Textarea rows={3} autoComplete="off" value={gKey} onChange={(e) => setGKey(e.target.value)} placeholder="-----BEGIN PRIVATE KEY-----…" className="font-mono text-xs" /></Field>
        </div>
      )}
      {smtp && (
        <div className="space-y-3 rounded-md border border-ink-200 p-3" data-testid="smtp-settings">
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Mailbox" name="smtpPreset"><Select value={smtpPreset} onChange={(e) => pickPreset(e.target.value)}><option value="gmail">Gmail / Google Workspace</option><option value="outlook">Outlook / Microsoft 365</option><option value="zoho">Zoho Mail (India)</option><option value="other">Other mail server</option></Select></Field>
            <Field label="Mail server" name="smtpHost" required><Input value={smtpHost} onChange={(e) => setSmtpHost(e.target.value)} placeholder="smtp.example.com" autoComplete="off" /></Field>
            <Field label="Port" name="smtpPort" hint={Number(smtpPort) === 465 ? "Encrypted from the start (SSL/TLS)" : "Encrypted with STARTTLS"}><Select value={smtpPort} onChange={(e) => setSmtpPort(e.target.value)}><option value="465">465</option><option value="587">587</option><option value="25">25</option><option value="2525">2525</option></Select></Field>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="E-mail address (login)" name="smtpUser" hint={initial?.hasCredentials ? "Settings are saved (hidden): fill login and password to replace them" : undefined}><Input type="email" value={smtpUser} onChange={(e) => setSmtpUser(e.target.value)} placeholder="coderscafe@gmail.com" autoComplete="off" /></Field>
            <Field label={smtpPreset === "gmail" ? "App password" : "Password"} name="smtpPass" hint={SMTP_PRESET[smtpPreset].help}><Input type="password" value={smtpPass} onChange={(e) => setSmtpPass(e.target.value)} autoComplete="new-password" /></Field>
            <Field label="Send as (optional)" name="mailFrom" hint="Defaults to the login address. Gmail only sends as your own address or an alias you added in Gmail."><Input value={mailFrom} onChange={(e) => setMailFrom(e.target.value)} placeholder="Coders Cafe <coderscafe@gmail.com>" /></Field>
            <Field label="Replies go to (optional)" name="mailReplyTo"><Input type="email" value={mailReplyTo} onChange={(e) => setMailReplyTo(e.target.value)} /></Field>
          </div>
        </div>
      )}
      {resend && (
        <div className="grid gap-3 rounded-md border border-ink-200 p-3 sm:grid-cols-2" data-testid="resend-settings">
          <Field label="Resend API key" name="resendKey" hint={initial?.hasCredentials ? "Settings are saved (hidden): fill the key and sender to replace them" : "Starts with re_. Your sending domain must be verified in Resend."}><Input type="password" value={resendKey} onChange={(e) => setResendKey(e.target.value)} autoComplete="off" placeholder="re_..." /></Field>
          <Field label="Send as" name="mailFrom" hint="An address on your verified domain"><Input value={mailFrom} onChange={(e) => setMailFrom(e.target.value)} placeholder="Coders Cafe <bills@coderscafe.in>" /></Field>
          <Field label="Replies go to (optional)" name="mailReplyTo"><Input type="email" value={mailReplyTo} onChange={(e) => setMailReplyTo(e.target.value)} /></Field>
          <Field label="Webhook signing secret (optional)" name="resendWebhook" hint="Hosted RESTORA only (the desktop app cannot receive webhooks): in Resend add a webhook to <your address>/api/webhooks/messaging/resend and paste its whsec_ secret"><Input type="password" value={resendWebhook} onChange={(e) => setResendWebhook(e.target.value)} autoComplete="off" placeholder="whsec_..." /></Field>
        </div>
      )}
      {emailProvider && (
        <fieldset className="space-y-2 rounded-md border border-ink-200 p-3">
          <legend className="px-1 text-sm font-semibold">What this e-mail sends</legend>
          <p className="text-xs text-ink-600">Password resets, address confirmations and security notices always use it. Campaigns and guest messages use it when you send them by e-mail.</p>
          <Checkbox label="E-mail the bill to the guest when it is paid (guests with an e-mail address who have not opted out)" checked={emailBill} onChange={setEmailBill} />
        </fieldset>
      )}
      {kind === "MESSAGING" && !emailProvider && (
        <fieldset className="space-y-2 rounded-md border border-ink-200 p-3">
          <legend className="px-1 text-sm font-semibold">Automatic customer messages (off unless ticked)</legend>
          <Field label="Channel" name="channel"><Select value={channel} onChange={(e) => setChannel(e.target.value)}><option value="SMS">SMS</option><option value="WHATSAPP">WhatsApp</option></Select></Field>
          {(Object.keys(templates) as Array<keyof typeof templates>).map((t) => <Checkbox key={t} label={humanize(t)} checked={templates[t]} onChange={(v) => setTemplates((x) => ({ ...x, [t]: v }))} />)}
        </fieldset>
      )}
      <Field label="Status" name="status"><Select value={status} onChange={(e) => setStatus(e.target.value)}><option value="CONNECTED">Connected</option><option value="DISCONNECTED">Disconnected</option></Select></Field>
    </FormDialog>
  );
}

function AccountingExportCard() {
  const { outletId, outlet } = useShell();
  const today = isoDay(new Date(), outlet?.timezone);
  const [format, setFormat] = useState("generic");
  const [from, setFrom] = useState(today.slice(0, 8) + "01");
  const [to, setTo] = useState(today);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [result, setResult] = useState<null | { empty: boolean; vouchers?: number; skippedAlreadyExported: number; checksum?: string; reconciliation?: Array<{ check: string; exported: number; finance: number; matches: boolean }>; warnings?: string[] }>(null);
  const run = async () => {
    setBusy(true);
    setErr(null);
    try {
      const r = await api<{ empty: boolean; filename?: string; mime?: string; file?: string; vouchers?: number; skippedAlreadyExported: number; checksum?: string; reconciliation?: Array<{ check: string; exported: number; finance: number; matches: boolean }>; warnings?: string[] }>("/api/integrations/accounting/export", { method: "POST", body: { format, outletId: outletId ?? undefined, from: `${from}T00:00:00.000Z`, to: `${to}T23:59:59.999Z` } });
      setResult(r);
      if (!r.empty && r.file && r.filename) {
        const url = URL.createObjectURL(new Blob([r.file], { type: r.mime }));
        const a = document.createElement("a");
        a.href = url;
        a.download = r.filename;
        a.click();
        URL.revokeObjectURL(url);
      }
    } catch (e) {
      setErr(formError(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card title="Accounting export">
      <p className="mb-3 text-sm text-ink-600">Balanced vouchers (sales, credit notes, receipts, refunds, expenses, vendor bills and payments, with reversals) from the books. Each document is exported once per format — a later export contains only what is new. This is the file export; use the sync below to send vouchers straight to Tally or Zoho Books.</p>
      <div className="grid gap-3 sm:grid-cols-4">
        <Field label="Format" name="format"><Select value={format} onChange={(e) => setFormat(e.target.value)}><option value="generic">Generic CSV</option><option value="tally">Tally XML</option><option value="zoho">Zoho Books CSV</option></Select></Field>
        <Field label="From" name="acc-from"><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label="To" name="acc-to"><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
        <div className="flex items-end"><Button variant="primary" onClick={run} loading={busy} disabled={!from || !to || from > to}><Icon name="download" /> Export</Button></div>
      </div>
      <FormAlert message={err} />
      {result && (result.empty ? <p className="mt-3 text-sm text-ink-600" data-testid="accounting-result">Nothing new to export ({result.skippedAlreadyExported} already exported).</p> : (
        <div className="mt-3 space-y-2" data-testid="accounting-result">
          <p className="text-sm">{result.vouchers} vouchers exported · {result.skippedAlreadyExported} already exported · checksum <code className="text-xs">{result.checksum?.slice(0, 12)}…</code></p>
          {result.warnings?.map((w) => <p key={w} role="alert" className="rounded-md border border-warn-200 bg-warn-50 px-3 py-2 text-sm text-warn-700">{w}</p>)}
          <ul className="text-sm">{result.reconciliation?.map((c) => <li key={c.check} className="flex items-center gap-2"><Badge tone={c.matches ? "ok" : "warn"}>{c.matches ? "Matches" : "Differs"}</Badge>{c.check}: {formatMoney(c.exported)} exported / {formatMoney(c.finance)} in the books</li>)}</ul>
        </div>
      ))}
    </Card>
  );
}

export function IntegrationsScreen() {
  const { outlets, feature } = useShell();
  const toast = useToast();
  const [tab, setTab] = useState<"connections" | "outbox" | "accounting" | "sheets" | "audit">("connections");
  const data = useQuery<Overview>("/api/integrations");
  const outbox = useQuery<Delivery[]>(tab === "outbox" ? "/api/integrations/deliveries" : null, { take: 100 });
  const audit = useQuery<AuditRow[]>(tab === "audit" ? "/api/integrations/audit" : null);
  const [editing, setEditing] = useState<Connection | "new" | null>(null);
  if (data.error) return <><PageHeader title="Integrations" /><ErrorState error={data.error} onRetry={data.reload} /></>;
  if (!data.data) return <LoadingState />;
  const dep = data.data.deployment;
  return (
    <>
      <PageHeader title="Integrations" subtitle="Payment gateway, ordering platforms, customer messaging, accounting, spreadsheets" actions={<Button variant="primary" onClick={() => setEditing("new")}><Icon name="plus" /> Connect</Button>} />
      <Tabs label="Integration sections" value={tab} onChange={setTab} options={[{ value: "connections", label: "Connections" }, { value: "outbox", label: "Outbox" }, { value: "accounting", label: "Accounting" }, { value: "sheets", label: "Spreadsheets" }, { value: "audit", label: "History" }]} />
      {tab === "connections" && (
        <div className="space-y-4">
          {feature("onlinePayments") && <Card title="Payment gateway (deployment)">
            <p className="flex flex-wrap items-center gap-2 text-sm" data-testid="deployment-payment"><span className="font-medium">{dep.payment.provider}</span><ModeBadge mode={dep.payment.mode} />{dep.payment.configured ? <Badge tone="ok">Configured</Badge> : <Badge tone="bad">Not configured</Badge>}{dep.payment.note && <span className="text-ink-500">{dep.payment.note}</span>}</p>
            <p className="mt-1 text-xs text-ink-500">Set on the server (environment). MOCK never moves money; SANDBOX uses the gateway&apos;s test keys; LIVE only with live keys. Mock providers in production: {dep.mockProvidersAllowed ? "allowed (non-public deployments only)" : "refused"}.</p>
          </Card>}
          <DataTable label="Connections" rows={data.data.connections} rowKey={(c) => c.id} empty="No integrations connected"
            columns={[
              { key: "k", header: "Type", cell: (c) => humanize(c.kind) },
              { key: "p", header: "Provider", cell: (c) => <span>{providerLabel(c.provider)}{c.outletId ? <span className="block text-xs text-ink-500">{outlets.find((o) => o.id === c.outletId)?.name ?? "Other outlet"}</span> : null}</span> },
              { key: "m", header: "Mode", cell: (c) => <ModeBadge mode={c.mode} /> },
              { key: "s", header: "Status", cell: (c) => <span className="flex flex-wrap gap-1"><Badge tone={c.status === "CONNECTED" ? "ok" : "neutral"}>{humanize(c.status)}</Badge>{!c.configured && <Badge tone="warn">Not configured</Badge>}</span> },
              { key: "h", header: "Last check", cell: (c) => <span className="text-xs">{c.lastSuccessAt ? `OK ${formatDateTime(c.lastSuccessAt)}` : "—"}{c.lastSuccessAt && c.kind === "PAYMENT" && c.provider === "razorpay" && <span className="block text-ink-500">Keys accepted. Account ID not verified.</span>}{c.lastFailureAt && <span className="block text-bad-600">Failed {formatDateTime(c.lastFailureAt)}{c.lastError ? `: ${c.lastError}` : ""}</span>}</span> },
              {
                key: "a", header: "", cell: (c) => (
                  <span className="flex justify-end gap-1">
                    <ActionButton size="sm" action={() => api(`/api/integrations/${c.id}/test`, { method: "POST", body: {} })} success="Connection checked" onDone={data.reload}>Test</ActionButton>
                    {c.kind === "MESSAGING" && EMAIL_PROVIDERS.has(c.provider) && <TestEmailButton connectionId={c.id} onDone={data.reload} />}
                    <Button size="sm" onClick={() => setEditing(c)}>Edit</Button>
                  </span>
                ),
              },
            ]} />
        </div>
      )}
      {tab === "outbox" && (
        <DataTable label="Outbox" rows={outbox.data ?? []} rowKey={(d) => d.id} loading={outbox.loading} error={outbox.error} onRetry={outbox.reload} empty="Nothing has been sent"
          columns={[
            { key: "c", header: "Created", cell: (d) => formatDateTime(d.createdAt) },
            { key: "k", header: "Kind", cell: (d) => humanize(d.kind) },
            { key: "p", header: "Provider", cell: (d) => <span>{d.provider} <ModeBadge mode={d.mode} /></span> },
            { key: "t", header: "To", cell: (d) => d.target ?? "—" },
            { key: "s", header: "Status", cell: (d) => <Badge tone={d.status === "FAILED" ? "bad" : d.status === "PENDING" ? "warn" : "ok"}>{humanize(d.status)}</Badge> },
            { key: "n", header: "Attempts", numeric: true, cell: (d) => `${d.attempts}/${d.maxAttempts}` },
            { key: "e", header: "Last error", cell: (d) => <span className="text-xs text-bad-600">{d.lastError ?? ""}</span> },
            { key: "r", header: "", cell: (d) => (d.status === "FAILED" && d.attempts < d.maxAttempts ? <ActionButton size="sm" action={() => api(`/api/integrations/deliveries/${d.id}/retry`, { method: "POST", body: {} })} success="Retried" onDone={outbox.reload}>Retry</ActionButton> : null) },
          ]} />
      )}
      {tab === "accounting" && <div className="space-y-4"><AccountingExportCard /><AccountingMappingCard /><AccountingSyncCard connections={data.data.connections} /></div>}
      {tab === "sheets" && <SheetsPanel connections={data.data.connections} />}
      {tab === "audit" && (
        <DataTable label="Integration history" rows={audit.data ?? []} rowKey={(a) => a.id} loading={audit.loading} error={audit.error} onRetry={audit.reload} empty="No history yet"
          columns={[
            { key: "c", header: "When", cell: (a) => formatDateTime(a.createdAt) },
            { key: "a", header: "Action", cell: (a) => humanize(a.action) },
            { key: "e", header: "What", cell: (a) => humanize(a.entityType) },
            { key: "d", header: "Detail", cell: (a) => <code className="block max-w-xl truncate text-xs">{a.after ?? ""}</code> },
          ]} />
      )}
      {editing && <ConnectionDialog open initial={editing === "new" ? undefined : editing} onClose={() => setEditing(null)} onDone={() => { setEditing(null); toast.show("Integration saved", "ok"); data.reload(); }} />}
    </>
  );
}

// ============================================================
// Printers & cash drawer
// ============================================================

type Printer = { id: string; name: string; role: string; station: string | null; transport: string; host: string | null; port: number; windowsPrinterName: string | null; width: number; paperWidthMm: number; kotDoubleSize?: boolean; cashDrawer: boolean; autoPrint: boolean; autoReceipt: boolean; autoBill?: boolean; active: boolean; lastStatus: string; lastError: string | null; lastSeenAt: string | null; mode: string };
type PrintJobRow = { id: string; kind: string; status: string; attempts: number; lastError: string | null; printerId: string; sourceType: string | null; sourceId: string | null; reason: string | null; createdAt: string; printedAt: string | null; claimedAt: string | null; nextAttemptAt: string | null };

/** Characters per line for a roll (Font A): what a new printer starts with when the paper width is chosen. */
const CHARS_FOR_PAPER: Record<string, number> = { "58": 32, "80": 48 };

/** What a print job's status means for paper. SPOOLED: Windows took it; RESTORA cannot see whether paper came out. */
const JOB_STATUS: Record<string, { label: string; tone: "ok" | "bad" | "neutral" | "warn" }> = {
  QUEUED: { label: "Waiting", tone: "warn" },
  PRINTING: { label: "Sending to Windows", tone: "warn" },
  PRINTED: { label: "Printed", tone: "ok" },
  SPOOLED: { label: "Sent to Windows (paper not confirmed)", tone: "neutral" },
  SIMULATED: { label: "Simulated", tone: "neutral" },
  FAILED: { label: "Failed", tone: "bad" },
};

const printsLabel = (p: Printer) =>
  p.role === "KOT" ? `KOT · ${p.station ?? "all stations"}` : p.role === "BOTH" ? `Receipts + KOT · ${p.station ?? "all stations"}` : "Receipts";

const connectionLabel = (p: Printer) =>
  p.transport === "SIMULATED" ? "Simulated" : p.transport === "WINDOWS" ? `Windows: ${p.windowsPrinterName ?? "?"} · ${p.paperWidthMm} mm` : `${p.host}:${p.port}`;

function PrinterDialog({ open, onClose, onDone, initial }: { open: boolean; onClose: () => void; onDone: (saved?: Printer) => void; initial?: Printer }) {
  const { outletId } = useShell();
  const [name, setName] = useState(initial?.name ?? "");
  const [role, setRole] = useState(initial?.role ?? "RECEIPT");
  const [station, setStation] = useState(initial?.station ?? "");
  const bridge = desktopPrintBridge();
  const windowsList = useWindowsPrinters(bridge);
  // Cloud-hosted restaurant: the Windows printer is on a counter PC that prints through its print station (Option A).
  const caps = useQuery<{ windowsPrinters: "this-computer" | "print-station" | "none" }>(bridge ? null : "/api/print/capabilities", { outletId });
  const viaStation = !bridge && caps.data?.windowsPrinters === "print-station";
  const [transport, setTransport] = useState(initial?.transport ?? (bridge ? "WINDOWS" : "NETWORK_ESCPOS"));
  const [host, setHost] = useState(initial?.host ?? "");
  const [port, setPort] = useState(String(initial?.port ?? 9100));
  const [windowsPrinterName, setWindowsPrinterName] = useState(initial?.windowsPrinterName ?? "");
  const [paper, setPaper] = useState(String(initial?.paperWidthMm ?? 80));
  const [width, setWidth] = useState(String(initial?.width ?? 48));
  const [cashDrawer, setCashDrawer] = useState(initial?.cashDrawer ?? false);
  const [autoPrint, setAutoPrint] = useState(initial?.autoPrint ?? true);
  const [autoReceipt, setAutoReceipt] = useState(initial?.autoReceipt ?? true);
  const [autoBill, setAutoBill] = useState(initial?.autoBill ?? true);
  const [kotDoubleSize, setKotDoubleSize] = useState(initial?.kotDoubleSize ?? false);
  const [active, setActive] = useState(initial?.active ?? true);
  const windows = transport === "WINDOWS";
  const kitchen = role === "KOT" || role === "BOTH";
  const receipts = role === "RECEIPT" || role === "BOTH";
  // The selected Windows printer first: an edited printer keeps its name even when Windows no longer lists it.
  const windowsNames = [...new Set([...(windowsPrinterName ? [windowsPrinterName] : []), ...(windowsList.list ?? []).map((p) => p.name)])];
  const body = {
    name: name.trim(), role, station: kitchen ? opt(station) ?? null : null, transport, host: transport === "NETWORK_ESCPOS" ? opt(host) ?? null : null, port: Number(port),
    windowsPrinterName: windows ? opt(windowsPrinterName) ?? null : null, paperWidthMm: Number(paper), width: Number(width),
    cashDrawer: windows ? false : cashDrawer, autoPrint, autoReceipt, autoBill, kotDoubleSize, active,
  };
  return (
    <FormDialog open={open} onClose={onClose} title={initial ? `Edit ${initial.name}` : "Add printer"} size="lg" submitLabel="Save"
      description="A Windows printer is a printer installed on this computer (for example an Epson on USB with its Epson driver); RESTORA Desktop prints to it silently. Network printers receive raw ESC/POS on a LAN address (port 9100). A simulated printer has no hardware: its jobs are recorded, never reported as printed."
      onSubmit={() => (initial ? api<Printer>(`/api/print/printers/${initial.id}`, { method: "PATCH", body }) : api<Printer>("/api/print/printers", { method: "POST", body: { ...body, outletId } }))}
      onDone={(saved) => onDone(saved)}>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Name" name="name" required><Input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} required /></Field>
        <Field label="Prints" name="role"><Select value={role} onChange={(e) => setRole(e.target.value)}><option value="RECEIPT">Receipts / bills</option><option value="KOT">Kitchen tickets (KOT)</option><option value="BOTH">Receipts and kitchen tickets</option></Select></Field>
        {kitchen && <Field label="Kitchen station" name="station" hint="Tickets of this station only. Empty = every station"><Input value={station} onChange={(e) => setStation(e.target.value)} placeholder="KITCHEN" /></Field>}
      </div>
      <div className="grid gap-3 sm:grid-cols-4">
        <Field label="Connection" name="transport">
          <Select value={transport} onChange={(e) => setTransport(e.target.value)}>
            {(bridge || (transport === "WINDOWS" && !viaStation)) && <option value="WINDOWS">Windows printer on this computer (USB)</option>}
            {viaStation && <option value="WINDOWS">Windows printer at a counter PC (print station)</option>}
            <option value="NETWORK_ESCPOS">Network (ESC/POS)</option>
            <option value="SIMULATED">Simulated (no hardware)</option>
          </Select>
        </Field>
        {windows && !bridge && (
          <Field label="Windows printer name" name="windowsPrinterName" required hint="Exactly as on the counter PC: RESTORA → Printing Status… lists its printers">
            <Input value={windowsPrinterName} onChange={(e) => setWindowsPrinterName(e.target.value)} maxLength={256} placeholder="EPSON TM-T88V Receipt" required />
          </Field>
        )}
        {windows && bridge && (
          <Field label="Windows printer" name="windowsPrinterName" required hint={windowsList.error ?? (windowsList.list && !windowsList.list.length ? "Windows reports no printers: install the printer's driver first" : undefined)}>
            <Select value={windowsPrinterName} onChange={(e) => setWindowsPrinterName(e.target.value)} required>
              <option value="">Choose…</option>
              {windowsNames.map((n) => <option key={n} value={n}>{windowsList.list?.find((p) => p.name === n)?.displayName ?? n}{windowsList.list && !windowsList.list.some((p) => p.name === n) ? " (not found in Windows)" : ""}</option>)}
            </Select>
          </Field>
        )}
        {transport === "NETWORK_ESCPOS" && <Field label="IP address" name="host" required><Input value={host} onChange={(e) => setHost(e.target.value)} placeholder="192.168.1.50" /></Field>}
        {transport === "NETWORK_ESCPOS" && <Field label="Port" name="port"><Input type="number" value={port} onChange={(e) => setPort(e.target.value)} /></Field>}
        <Field label="Paper" name="paperWidthMm"><Select value={paper} onChange={(e) => { setPaper(e.target.value); setWidth(String(CHARS_FOR_PAPER[e.target.value] ?? 48)); }}><option value="80">80 mm roll</option><option value="58">58 mm roll</option></Select></Field>
        <Field label="Characters / line" name="width" hint={paper === "58" ? "58 mm: 24–42 (usually 32)" : "80 mm: 32–64 (usually 42 or 48)"}><Input type="number" value={width} onChange={(e) => setWidth(e.target.value)} /></Field>
      </div>
      <div className="flex flex-wrap gap-4">
        {!windows && <Checkbox label="Cash drawer connected" checked={cashDrawer} onChange={setCashDrawer} />}
        {kitchen && <Checkbox label="Print new tickets automatically" checked={autoPrint} onChange={setAutoPrint} />}
        {kitchen && <Checkbox label="Large print on kitchen tickets (double size)" checked={kotDoubleSize} onChange={setKotDoubleSize} />}
        {receipts && <Checkbox label="Print the bill when the order is sent to the kitchen" checked={autoBill} onChange={setAutoBill} />}
        {receipts && <Checkbox label="Print the receipt automatically when the bill is paid" checked={autoReceipt} onChange={setAutoReceipt} />}
        <Checkbox label="Active" checked={active} onChange={setActive} />
      </div>
      {windows && <p className="text-xs text-ink-600">RESTORA hands each ticket to Windows; it cannot see whether paper came out. A cash drawer on a USB printer opens through the printer driver&apos;s own setting, not from RESTORA.</p>}
    </FormDialog>
  );
}

type WindowsPrinter = { name: string; displayName: string; isDefault: boolean };
type DesktopPrintResult = { ok: boolean; simulated?: boolean; deviceName?: string; error?: string };
type DesktopPrintBridge = { printers: () => Promise<WindowsPrinter[]>; testPrint: (name?: string) => Promise<DesktopPrintResult> };

/** RESTORA Desktop's printer bridge (preload), or null in a browser. */
function desktopPrintBridge(): DesktopPrintBridge | null {
  const b = (globalThis as { aharosDesktop?: Partial<DesktopPrintBridge> }).aharosDesktop;
  return b?.printers && b?.testPrint ? (b as DesktopPrintBridge) : null;
}

function useWindowsPrinters(bridge: DesktopPrintBridge | null) {
  const [list, setList] = useState<WindowsPrinter[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!bridge) return;
    bridge.printers().then(setList, (e: unknown) => setError(e instanceof Error ? e.message : "Could not read the Windows printers"));
  }, [bridge]);
  return { list, error };
}

/**
 * RESTORA Desktop only: the printers installed in Windows on this computer (for example an Epson TM on USB with its
 * Epson driver), with a silent test print through the Windows spooler (desktop/main/hardware.ts). Add one above as a
 * "Windows printer" for automatic kitchen tickets and receipts; the bill page's Print dialog can also use any of them.
 */
export function WindowsPrintersPanel() {
  const bridge = useState(desktopPrintBridge)[0];
  const { list, error } = useWindowsPrinters(bridge);
  const [result, setResult] = useState<Record<string, string>>({});
  if (!bridge) return null;
  const test = async (name: string) => {
    setResult((r) => ({ ...r, [name]: "Sending…" }));
    try {
      const r = await bridge.testPrint(name);
      setResult((s) => ({ ...s, [name]: r.ok ? "Sent to Windows. Check the paper: both side lines of the frame should show." : `Failed: ${r.error ?? "printer unavailable"}` }));
    } catch (e) {
      setResult((s) => ({ ...s, [name]: `Failed: ${e instanceof Error ? e.message : "printer unavailable"}` }));
    }
  };
  return (
    <section aria-labelledby="windows-printers" className="mt-6">
      <h2 id="windows-printers" className="mb-1 text-sm font-semibold">This computer&apos;s Windows printers</h2>
      <p className="mb-2 text-xs text-ink-600">
        USB printers installed in Windows (for example an Epson TM with its Epson driver). To print kitchen tickets and receipts automatically, add one above with &quot;Add printer&quot; → Connection &quot;Windows printer&quot;. &quot;Sent to Windows&quot; means Windows took the page; check the paper.
      </p>
      {error && <p role="alert" className="text-sm text-bad-600">{error}</p>}
      <DataTable label="Windows printers" rows={list ?? []} rowKey={(p) => p.name} loading={list === null && !error} empty="Windows reports no printers on this computer"
        columns={[
          { key: "n", header: "Printer", cell: (p) => <span><span className="font-medium">{p.displayName}</span>{p.isDefault && <Badge className="ml-2">Windows default</Badge>}</span> },
          { key: "r", header: "Test", cell: (p) => <span className="flex flex-col items-start gap-1"><Button size="sm" onClick={() => void test(p.name)}>Test print</Button>{result[p.name] && <span role="status" className="text-xs text-ink-600">{result[p.name]}</span>}</span> },
        ]} />
    </section>
  );
}

/** What to check when a test page does not come out, by how the printer is connected. */
export function printerTroubleshooting(p: Pick<Printer, "transport">): string[] {
  if (p.transport === "WINDOWS") {
    return [
      "The printer is switched on, has paper, and its cover is closed.",
      "Windows lists it under Settings > Bluetooth & devices > Printers, with its own driver (for example the Epson TM driver), and Windows can print a test page from there.",
      "The name chosen in RESTORA is exactly the one Windows shows.",
      "RESTORA is open on the computer the printer is plugged into. On a hosted restaurant, that counter computer's print station must be on and signed in.",
    ];
  }
  if (p.transport === "NETWORK_ESCPOS") {
    return [
      "The printer is switched on, has paper, and its cover is closed.",
      "Its network cable is plugged in, or it is on the restaurant's Wi-Fi, and the light for the network is on.",
      "The IP address matches the one the printer prints on its own settings page (hold the feed button while switching it on).",
      "This computer and the printer are on the same network, and the port is 9100.",
    ];
  }
  return ["This printer is set to Simulated: nothing reaches paper. Edit it and choose its real connection."];
}

/**
 * After a printer is added: a test page goes out at once and the person says whether it printed. "No" lists what to
 * check for that kind of connection. Nothing is remembered: the next test print can be done from the table.
 */
function TestPrintCheck({ printer, onClose }: { printer: Printer; onClose: () => void }) {
  const [state, setState] = useState<"sending" | "sent" | "failed" | "printed" | "not-printed">("sending");
  const [error, setError] = useState<string | null>(null);
  const send = useCallback(async () => {
    setState("sending");
    setError(null);
    try {
      const job = await api<{ status: string; lastError?: string | null }>(`/api/print/printers/${printer.id}/test`, { method: "POST", body: {} });
      if (job.status === "FAILED") {
        setError(job.lastError ?? "The printer did not take the page");
        setState("failed");
      } else setState("sent");
    } catch (e) {
      setError(describeError(e));
      setState("failed");
    }
  }, [printer.id]);
  useEffect(() => { void send(); }, [send]);
  const tips = printerTroubleshooting(printer);
  return (
    <section aria-label={`Test print for ${printer.name}`} className="mb-4 rounded-xl border border-ink-200 bg-paper p-4 shadow-card">
      <h2 className="text-sm font-semibold text-ink-900">Test print: {printer.name}</h2>
      {state === "sending" && <p className="mt-1 text-sm text-ink-700">Sending a test page…</p>}
      {state === "sent" && (
        <>
          <p className="mt-1 text-sm text-ink-700">A test page was sent{printer.transport === "WINDOWS" ? " (it can take a few seconds to reach Windows)" : ""}. Did it come out of the printer?</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button variant="primary" onClick={() => setState("printed")}>Yes, it printed</Button>
            <Button variant="secondary" onClick={() => setState("not-printed")}>No</Button>
          </div>
        </>
      )}
      {state === "printed" && (
        <div className="mt-1 flex flex-wrap items-center gap-2">
          <p className="text-sm text-ok-700">{printer.name} is ready.</p>
          <Button size="sm" variant="secondary" onClick={onClose}>Done</Button>
        </div>
      )}
      {(state === "failed" || state === "not-printed") && (
        <>
          <p className="mt-1 text-sm text-bad-700">{state === "failed" ? `The test page did not go out${error ? `: ${error}` : "."}` : "Nothing came out. Check these, then send the test page again:"}</p>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-ink-700">{tips.map((t) => <li key={t}>{t}</li>)}</ul>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button variant="primary" onClick={() => void send()}>Send the test page again</Button>
            <Button variant="secondary" onClick={onClose}>Close</Button>
          </div>
        </>
      )}
    </section>
  );
}

/** Which jobs no active printer takes: kitchen tickets, bills. */
export function printerCoverageGaps(printers: Array<Pick<Printer, "role" | "active">>): Array<"kitchen" | "bills"> {
  const live = printers.filter((p) => p.active);
  const gaps: Array<"kitchen" | "bills"> = [];
  if (!live.some((p) => p.role === "KOT" || p.role === "BOTH")) gaps.push("kitchen");
  if (!live.some((p) => p.role === "RECEIPT" || p.role === "BOTH")) gaps.push("bills");
  return gaps;
}

type DeviceRow = { kind: "printer" | "print-station" | "desktop" | "till"; id: string; name: string; state: "ok" | "problem" | "idle"; lastSeenAt: string | null; detail: string };
const DEVICE_KIND: Record<DeviceRow["kind"], string> = { printer: "Printer", "print-station": "Print station (counter PC)", desktop: "Linked desktop", till: "Enrolled till" };
const DEVICE_STATE: Record<DeviceRow["state"], { label: string; tone: "ok" | "bad" | "neutral" }> = { ok: { label: "Working", tone: "ok" }, problem: { label: "Needs attention", tone: "bad" }, idle: { label: "Idle", tone: "neutral" } };

/** Every device at the outlet with its state, problems first (GET /api/system/device-health). */
function DeviceHealthTable({ outletId }: { outletId: string }) {
  const q = useQuery<{ problems: number; devices: DeviceRow[] }>("/api/system/device-health", { outletId });
  return (
    <>
      <h2 className="mb-2 mt-6 text-sm font-semibold">Devices at this outlet</h2>
      <DataTable label="Devices" rows={q.data?.devices ?? []} rowKey={(d) => `${d.kind}:${d.id}`} loading={q.loading} error={q.error} onRetry={q.reload} empty="No devices yet"
        columns={[
          { key: "n", header: "Device", cell: (d) => <span><span className="font-medium">{d.name}</span><span className="block text-xs text-ink-600">{DEVICE_KIND[d.kind]}</span></span> },
          { key: "s", header: "State", cell: (d) => <Badge tone={DEVICE_STATE[d.state].tone}>{DEVICE_STATE[d.state].label}</Badge> },
          { key: "d", header: "Detail", cell: (d) => <span className="text-sm">{d.detail}</span> },
          { key: "l", header: "Last seen", cell: (d) => (d.lastSeenAt ? formatDateTime(d.lastSeenAt) : "Never") },
        ]} />
    </>
  );
}

export function PrintersScreen() {
  const { outletId, can } = useShell();
  const printers = useQuery<Printer[]>(outletId ? "/api/print/printers" : null, { outletId: outletId ?? undefined });
  const jobs = useQuery<PrintJobRow[]>(outletId ? "/api/print/jobs" : null, { outletId: outletId ?? undefined, take: 50 });
  const [editing, setEditing] = useState<Printer | "new" | null>(null);
  const [testing, setTesting] = useState<Printer | null>(null);
  const reload = () => { printers.reload(); jobs.reload(); };
  const manage = can("outlet.manage");
  const gaps = printers.data && printers.data.length ? printerCoverageGaps(printers.data) : [];
  // Windows printer jobs finish a moment later (RESTORA Desktop sends them): refresh while any is still on its way.
  const pending = (jobs.data ?? []).some((j) => j.status === "QUEUED" || j.status === "PRINTING" || (j.status === "FAILED" && j.nextAttemptAt));
  useEffect(() => {
    if (!pending) return;
    const t = setInterval(() => { jobs.reload(); printers.reload(); }, 3000);
    return () => clearInterval(t);
  }, [pending]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <>
      <PageHeader title="Printers & cash drawer" subtitle="Receipt and kitchen printers at this outlet"
        actions={<>
          {can("payment.take") && <ActionButton action={() => api<{ kicked: boolean; reason?: string }>("/api/print/drawer/kick", { method: "POST", body: { outletId, reason: "Opened from settings" } })} success="Drawer command sent" onDone={jobs.reload}><Icon name="cash" /> Open drawer</ActionButton>}
          {manage && <Button variant="primary" onClick={() => setEditing("new")}><Icon name="plus" /> Add printer</Button>}
        </>} />
      {testing && <TestPrintCheck key={testing.id} printer={testing} onClose={() => { setTesting(null); reload(); }} />}
      {manage && printers.data && printers.data.length === 0 && (
        <section aria-label="Set up a printer" className="mb-4 rounded-xl border border-brand-200 bg-brand-50 p-4">
          <h2 className="text-sm font-semibold text-ink-900">Set up your first printer</h2>
          <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-ink-800">
            <li>Connect the printer: USB to the counter computer (install its Windows driver first), or a network cable to the restaurant&apos;s router.</li>
            <li>Choose Add printer: give it a name, say what it prints (bills, kitchen tickets or both) and how it is connected.</li>
            <li>RESTORA sends a test page straight away and asks whether it came out.</li>
          </ol>
          <Button className="mt-3" variant="primary" onClick={() => setEditing("new")}><Icon name="plus" /> Add your first printer</Button>
          <p className="mt-2 text-xs text-ink-600">Until a printer is set up, bills can still be printed from the browser.</p>
        </section>
      )}
      {manage && gaps.length > 0 && (
        <p role="status" className="mb-3 rounded-lg border border-warn-200 bg-warn-50 px-3 py-2 text-sm text-ink-800">
          {gaps.includes("kitchen") && "No active printer prints kitchen tickets: the kitchen sees orders on its screen only. "}
          {gaps.includes("bills") && "No active printer prints bills: bills print from the browser."}
        </p>
      )}
      <DataTable label="Printers" rows={printers.data ?? []} rowKey={(p) => p.id} loading={printers.loading} error={printers.error} onRetry={printers.reload} empty="No printers set up — receipts can still be printed from the browser"
        columns={[
          { key: "n", header: "Name", cell: (p) => <span><span className="font-medium">{p.name}</span>{!p.active && <Badge className="ml-2">Inactive</Badge>}</span> },
          { key: "r", header: "Prints", cell: (p) => <span>{printsLabel(p)}{p.autoBill && (p.role === "RECEIPT" || p.role === "BOTH") && <span className="block text-xs text-ink-600">Bill prints with the KOT</span>}{p.autoReceipt && (p.role === "RECEIPT" || p.role === "BOTH") && <span className="block text-xs text-ink-600">Receipt prints when paid</span>}</span> },
          { key: "t", header: "Connection", cell: (p) => <span>{connectionLabel(p)} <ModeBadge mode={p.mode} /></span> },
          { key: "d", header: "Drawer", cell: (p) => (p.cashDrawer ? "Yes" : "—") },
          {
            key: "s", header: "Status", cell: (p) => p.transport === "WINDOWS" && p.lastStatus !== "OFFLINE"
              ? <span className="text-xs text-ink-600">{p.lastSeenAt ? `Last job sent to Windows ${formatDateTime(p.lastSeenAt)}` : "No job yet"}</span>
              : <span><Badge tone={p.lastStatus === "ONLINE" ? "ok" : p.lastStatus === "OFFLINE" ? "bad" : "neutral"}>{humanize(p.lastStatus)}</Badge>{p.lastError && <span className="block text-xs text-bad-600">{p.lastError}</span>}</span>,
          },
          {
            key: "a", header: "", cell: (p) => manage ? (
              <span className="flex justify-end gap-1">
                {p.transport !== "WINDOWS" && <ActionButton size="sm" action={() => api(`/api/print/printers/${p.id}/status`)} success="Status checked" onDone={printers.reload}>Check</ActionButton>}
                <ActionButton size="sm" action={() => api(`/api/print/printers/${p.id}/test`, { method: "POST", body: {} })} success="Test page sent" onDone={reload}>Test print</ActionButton>
                <Button size="sm" onClick={() => setEditing(p)}>Edit</Button>
              </span>
            ) : null,
          },
        ]} />
      {manage && <WindowsPrintersPanel />}
      {manage && outletId && <DeviceHealthTable outletId={outletId} />}
      <h2 className="mb-2 mt-6 text-sm font-semibold">Recent print jobs</h2>
      <DataTable label="Print jobs" rows={jobs.data ?? []} rowKey={(j) => j.id} loading={jobs.loading} error={jobs.error} onRetry={jobs.reload} empty="No print jobs yet"
        columns={[
          { key: "c", header: "When", cell: (j) => formatDateTime(j.createdAt) },
          { key: "k", header: "Kind", cell: (j) => humanize(j.kind) },
          { key: "p", header: "Printer", cell: (j) => printers.data?.find((p) => p.id === j.printerId)?.name ?? "—" },
          { key: "s", header: "Status", cell: (j) => <Badge tone={JOB_STATUS[j.status]?.tone ?? "neutral"}>{JOB_STATUS[j.status]?.label ?? humanize(j.status)}</Badge> },
          { key: "n", header: "Attempts", numeric: true, cell: (j) => j.attempts },
          { key: "e", header: "Detail", cell: (j) => <span className="text-xs">{j.reason ? `Reprint: ${j.reason}` : ""}{j.lastError ? <span className="block text-bad-600">{j.lastError}</span> : null}{j.status === "FAILED" && j.nextAttemptAt ? <span className="block text-ink-600">Tries again by itself at {formatDateTime(j.nextAttemptAt)}</span> : null}</span> },
          { key: "r", header: "", cell: (j) => (j.status === "FAILED" && j.attempts < 5 ? <ActionButton size="sm" action={() => api(`/api/print/jobs/${j.id}/retry`, { method: "POST", body: {} })} success="Retried" onDone={reload}>Retry</ActionButton> : null) },
        ]} />
      {editing && <PrinterDialog open initial={editing === "new" ? undefined : editing} onClose={() => setEditing(null)} onDone={(saved) => { const added = editing === "new"; setEditing(null); reload(); if (added && saved?.id && saved.active !== false) setTesting(saved); }} />}
    </>
  );
}
