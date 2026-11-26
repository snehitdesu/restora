"use client";

/**
 * Campaigns: one message to the guests who agreed to offers on a channel. The audience is a rule set evaluated when the
 * campaign is sent (consent, spend, visits, last visit, birthday month, tier); every message carries a one-click
 * unsubscribe link; quiet hours and the weekly cap per guest are enforced by the server.
 */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { api } from "@/lib/api/client";
import { BACKGROUND_HEADER } from "@/constants/auth";
import { useAction, useQuery } from "@/lib/hooks/useApi";
import { useQueryState } from "@/lib/hooks/useQueryState";
import { useShell } from "@/lib/shellContext";
import { formatDateTime, formatMoney, humanize } from "@/lib/format";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { Badge } from "@/components/ui/Badge";
import { Dialog } from "@/components/ui/Dialog";
import { Field, FormDialog, Input, Select, Textarea, opt, optNum } from "@/components/ui/Form";
import { DataTable } from "@/components/ui/Table";
import { Card, Details, PageHeader, Stat } from "@/components/ui/Page";
import { ErrorState, LoadingState } from "@/components/ui/States";
import { FilterBar, SelectFilter } from "@/components/ui/Filters";
import type { CouponRow, TierRow } from "@/features/backoffice/growthCoupons";

export const CHANNELS = [{ value: "WHATSAPP", label: "WhatsApp" }, { value: "SMS", label: "SMS" }, { value: "EMAIL", label: "E-mail" }] as const;
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const STATUS_TONE: Record<string, "neutral" | "info" | "ok" | "warn" | "bad" | "brand"> = { DRAFT: "neutral", SCHEDULED: "info", SENDING: "warn", HAND_SENDING: "warn", SENT: "ok", CANCELLED: "bad" };
/** HAND_SENDING: a WhatsApp campaign the owner is sending from his own WhatsApp (HandSendPanel). */
export const statusLabel = (s: string) => (s === "HAND_SENDING" ? "Sending from your WhatsApp" : humanize(s));

type Audience = { segment?: string; minOrders?: number; minSpend?: number; lastOrderBeforeDays?: number; lastOrderWithinDays?: number; birthdayMonth?: number; anniversaryMonth?: number; tier?: string };
export type CampaignRow = {
  id: string; name: string; channel: "SMS" | "WHATSAPP" | "EMAIL"; kind: string; audience: Audience; body: string; couponId: string | null; status: string;
  scheduledAt: string | null; startedAt: string | null; completedAt: string | null; recipientCount: number; createdAt: string;
};
type Detail = { campaign: CampaignRow; recipients: Record<string, number>; skippedBecause: Array<{ reason: string; count: number }>; deliveries: Record<string, number>; results?: Results };
type Preview = { matching: number; optedInOnChannel: number; sample: string[] };

const channelLabel = (c: string) => CHANNELS.find((x) => x.value === c)?.label ?? humanize(c);

export function audienceSummary(a: Audience): string {
  const parts = [
    a.segment ? `${humanize(a.segment)} guests` : null,
    a.minOrders ? `${a.minOrders}+ orders` : null,
    a.minSpend ? `₹${a.minSpend}+ spent` : null,
    a.lastOrderBeforeDays ? `last visit over ${a.lastOrderBeforeDays} days ago` : null,
    a.lastOrderWithinDays ? `visited in the last ${a.lastOrderWithinDays} days` : null,
    a.birthdayMonth ? `birthday in ${MONTHS[a.birthdayMonth - 1]}` : null,
    a.anniversaryMonth ? `anniversary in ${MONTHS[a.anniversaryMonth - 1]}` : null,
    a.tier ? `${a.tier} tier` : null,
  ].filter(Boolean);
  return parts.length ? parts.join(", ") : "Everyone who agreed to offers";
}

const PLACEHOLDER_HELP = "{name} · {restaurant} · {code} (needs a coupon) · {referral} (the guest's own referral code)";

/** Ready-made first campaigns (UX fix list 2026-11-25: an empty Campaigns screen offers somewhere to start). */
export const CAMPAIGN_TEMPLATES: Array<{ name: string; body: string; audience: Audience; hint: string }> = [
  { name: "Weekend special", body: "Hi {name}! This weekend at {restaurant}: our chef's special. See you soon!", audience: {}, hint: "Everyone who agreed to offers" },
  { name: "We miss you", body: "Hi {name}, it's been a while! Come back to {restaurant} this week, we'd love to see you.", audience: { lastOrderBeforeDays: 30 }, hint: "Guests not seen for 30 days" },
  { name: "Thank you, regulars", body: "Hi {name}, thank you for being a regular at {restaurant}! Your next coffee is on us.", audience: { minOrders: 5 }, hint: "Guests with 5 or more visits" },
];

function CampaignDialog({ campaign, template, onClose, onDone }: { campaign?: CampaignRow; template?: (typeof CAMPAIGN_TEMPLATES)[number]; onClose: () => void; onDone: (c: CampaignRow) => void }) {
  const tiers = useQuery<TierRow[]>("/api/growth/tiers");
  const coupons = useQuery<CouponRow[]>("/api/growth/coupons", { active: "true" });
  const a = campaign?.audience ?? template?.audience ?? {};
  const [name, setName] = useState(campaign?.name ?? template?.name ?? "");
  const [channel, setChannel] = useState<CampaignRow["channel"]>(campaign?.channel ?? "WHATSAPP");
  const [body, setBody] = useState(campaign?.body ?? template?.body ?? "");
  const [couponId, setCouponId] = useState(campaign?.couponId ?? "");
  const [segment, setSegment] = useState(a.segment ?? "");
  const [minOrders, setMinOrders] = useState(a.minOrders != null ? String(a.minOrders) : "");
  const [minSpend, setMinSpend] = useState(a.minSpend != null ? String(a.minSpend) : "");
  const [before, setBefore] = useState(a.lastOrderBeforeDays != null ? String(a.lastOrderBeforeDays) : "");
  const [within, setWithin] = useState(a.lastOrderWithinDays != null ? String(a.lastOrderWithinDays) : "");
  const [bMonth, setBMonth] = useState(a.birthdayMonth != null ? String(a.birthdayMonth) : "");
  const [aMonth, setAMonth] = useState(a.anniversaryMonth != null ? String(a.anniversaryMonth) : "");
  const [tier, setTier] = useState(a.tier ?? "");
  const audience: Audience = {
    ...(segment ? { segment } : {}), ...(optNum(minOrders) !== undefined ? { minOrders: optNum(minOrders) } : {}), ...(optNum(minSpend) !== undefined ? { minSpend: optNum(minSpend) } : {}),
    ...(optNum(before) !== undefined ? { lastOrderBeforeDays: optNum(before) } : {}), ...(optNum(within) !== undefined ? { lastOrderWithinDays: optNum(within) } : {}),
    ...(bMonth ? { birthdayMonth: Number(bMonth) } : {}), ...(aMonth ? { anniversaryMonth: Number(aMonth) } : {}), ...(tier ? { tier } : {}),
  };
  // Live audience size: asked of the server (the rules run on real consent and order data), debounced.
  const [preview, setPreview] = useState<Preview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [counting, setCounting] = useState(true);
  const key = JSON.stringify([channel, audience]);
  useEffect(() => {
    const ctrl = new AbortController();
    // The last count stays on screen while the new one is worked out (no flicker to "Counting…").
    setCounting(true);
    const t = setTimeout(() => {
      api<Preview>("/api/growth/campaigns/preview", { method: "POST", body: { channel, audience }, signal: ctrl.signal })
        .then((p) => { if (!ctrl.signal.aborted) { setPreview(p); setPreviewError(null); setCounting(false); } })
        .catch((e) => { if (!ctrl.signal.aborted && (e as { name?: string })?.name !== "AbortError") { setPreview(null); setPreviewError("Check the audience rules"); setCounting(false); } });
    }, 350);
    return () => { clearTimeout(t); ctrl.abort(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const payload = { name: name.trim(), channel, audience, body: body.trim(), couponId: couponId || null };
  return (
    <FormDialog open onClose={onClose} size="lg" title={campaign ? "Edit campaign" : "New campaign"} submitLabel={campaign ? "Save draft" : "Save as draft"}
      description="You review and send it from the next screen. Only guests who agreed to offers on this channel are ever written to."
      onSubmit={() => (campaign ? api<CampaignRow>(`/api/growth/campaigns/${campaign.id}`, { method: "PATCH", body: payload }) : api<CampaignRow>("/api/growth/campaigns", { method: "POST", body: payload }))} onDone={onDone}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Name" name="name" required hint="Only staff see this"><Input value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={80} /></Field>
        <Field label="Channel" name="channel" required>
          <Select value={channel} onChange={(e) => setChannel(e.target.value as CampaignRow["channel"])}>{CHANNELS.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}</Select>
        </Field>
      </div>
      <fieldset className="rounded-md border border-ink-200 p-3">
        <legend className="px-1 text-sm font-medium text-ink-700">Who</legend>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Segment" name="segment"><Select value={segment} onChange={(e) => setSegment(e.target.value)}><option value="">Anyone</option>{["NEW", "RETURNING", "VIP", "INACTIVE"].map((s) => <option key={s} value={s}>{humanize(s)}</option>)}</Select></Field>
          <Field label="At least this many orders" name="minOrders"><Input type="number" inputMode="numeric" min={0} step={1} value={minOrders} onChange={(e) => setMinOrders(e.target.value)} /></Field>
          <Field label="Spent at least (₹)" name="minSpend"><Input type="number" inputMode="decimal" min={0} step="any" value={minSpend} onChange={(e) => setMinSpend(e.target.value)} /></Field>
          <Field label="Last visit over … days ago" name="lastOrderBeforeDays"><Input type="number" inputMode="numeric" min={1} step={1} value={before} onChange={(e) => setBefore(e.target.value)} /></Field>
          <Field label="Visited in the last … days" name="lastOrderWithinDays"><Input type="number" inputMode="numeric" min={1} step={1} value={within} onChange={(e) => setWithin(e.target.value)} /></Field>
          <Field label="Tier" name="audience"><Select value={tier} onChange={(e) => setTier(e.target.value)} disabled={!tiers.data?.length}><option value="">Any tier</option>{(tiers.data ?? []).map((t) => <option key={t.code} value={t.code}>{t.name}</option>)}</Select></Field>
          <Field label="Birthday month" name="birthdayMonth"><Select value={bMonth} onChange={(e) => setBMonth(e.target.value)}><option value="">Any</option>{MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}</Select></Field>
          <Field label="Anniversary month" name="anniversaryMonth"><Select value={aMonth} onChange={(e) => setAMonth(e.target.value)}><option value="">Any</option>{MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}</Select></Field>
        </div>
        <p className="mt-3 text-sm" role="status" aria-live="polite">
          {previewError ? <span className="text-bad-600">{previewError}</span> : preview ? (
            <>
              <strong className="text-ink-900">{preview.matching}</strong> {preview.matching === 1 ? "guest matches" : "guests match"}
              <span className="text-ink-500"> · {preview.optedInOnChannel} agreed to {channelLabel(channel)} offers{preview.sample.length ? ` · e.g. ${preview.sample.slice(0, 3).join(", ")}` : ""}</span>
              {counting && <span className="text-ink-500"> · updating…</span>}
            </>
          ) : <span className="text-ink-500">Counting…</span>}
        </p>
      </fieldset>
      <Field label="Message" name="body" required hint={`Placeholders: ${PLACEHOLDER_HELP}. An unsubscribe link is added to every message.`}>
        <Textarea value={body} onChange={(e) => setBody(e.target.value)} required minLength={5} maxLength={600} rows={4} />
      </Field>
      <Field label="Coupon to include" name="couponId" hint="Fills {code} in the message">
        <Select value={couponId} onChange={(e) => setCouponId(e.target.value)}><option value="">None</option>{(coupons.data ?? []).map((c) => <option key={c.id} value={c.id}>{c.code} — {c.name}</option>)}</Select>
      </Field>
    </FormDialog>
  );
}

export function CampaignsScreen() {
  const router = useRouter();
  const { can } = useShell();
  const [status, setStatus] = useQueryState<string>("status", "", ["DRAFT", "SCHEDULED", "SENDING", "HAND_SENDING", "SENT", "CANCELLED"]);
  const list = useQuery<CampaignRow[]>("/api/growth/campaigns", { status: status || undefined });
  const [creating, setCreating] = useState(false);
  const [template, setTemplate] = useState<(typeof CAMPAIGN_TEMPLATES)[number] | undefined>(undefined);
  const [joining, setJoining] = useState(false);
  return (
    <>
      <PageHeader title="Campaigns" subtitle="Offers to guests who agreed to hear from you" actions={
        <>
          {can("customer.manage") && <Button onClick={() => setJoining(true)}><Icon name="user" /> Guest messaged us</Button>}
          {can("growth.manage") && <Button variant="primary" onClick={() => setCreating(true)}><Icon name="plus" /> New campaign</Button>}
        </>
      } />
      {can("growth.manage") && can("customer.view") && <TodayWhatsAppCard />}
      <FilterBar><SelectFilter label="Status" value={status} onChange={setStatus} options={["DRAFT", "SCHEDULED", "SENDING", "HAND_SENDING", "SENT", "CANCELLED"].map((s) => ({ value: s, label: statusLabel(s) }))} /></FilterBar>
      <DataTable label="Campaigns" rows={list.data ?? []} rowKey={(r) => r.id} loading={list.loading} error={list.error} onRetry={list.reload} onRowClick={(r) => router.push(`/customers/campaigns/${r.id}`)}
        empty={status ? "No campaigns with this status" : "No campaigns yet"}
        emptyHint={!status && can("growth.manage") ? (
          <div className="flex flex-col items-center gap-2">
            <p className="text-sm text-ink-500">Start from a ready message:</p>
            <div className="flex flex-wrap justify-center gap-2">
              {CAMPAIGN_TEMPLATES.map((t) => <Button key={t.name} onClick={() => { setTemplate(t); setCreating(true); }} title={t.hint}>{t.name}</Button>)}
            </div>
          </div>
        ) : status ? "Clear the status filter to see every campaign." : undefined}
        columns={[
          { key: "n", header: "Name", cell: (r) => <span className="font-medium text-ink-900">{r.name}</span> },
          { key: "c", header: "Channel", cell: (r) => channelLabel(r.channel) },
          { key: "a", header: "Audience", cell: (r) => <span className="text-ink-500">{audienceSummary(r.audience)}</span> },
          { key: "s", header: "Status", cell: (r) => <Badge tone={STATUS_TONE[r.status] ?? "neutral"}>{statusLabel(r.status)}</Badge> },
          { key: "w", header: "When", cell: (r) => formatDateTime(r.completedAt ?? r.scheduledAt ?? r.createdAt) },
          { key: "r", header: "Guests", numeric: true, cell: (r) => (r.recipientCount || "—") },
        ]} />
      {creating && <CampaignDialog template={template} onClose={() => { setCreating(false); setTemplate(undefined); }} onDone={(c) => router.push(`/customers/campaigns/${c.id}`)} />}
      {joining && <WhatsAppJoinDialog onClose={() => setJoining(false)} />}
    </>
  );
}

function ScheduleDialog({ campaign, onClose, onDone }: { campaign: CampaignRow; onClose: () => void; onDone: () => void }) {
  const [mode, setMode] = useState<"now" | "later">("now");
  const [at, setAt] = useState("");
  return (
    <FormDialog open onClose={onClose} title="Send campaign" submitLabel={mode === "now" ? "Send now" : "Schedule"}
      description="Guests are checked again at send time: anyone who has since unsubscribed, or who has reached this week's limit, is skipped. Messages wait for the morning during quiet hours."
      onSubmit={() => api(`/api/growth/campaigns/${campaign.id}/schedule`, { method: "POST", body: mode === "later" && at ? { at: new Date(at).toISOString() } : {} })} onDone={onDone}>
      <Field label="When" name="at">
        <Select value={mode} onChange={(e) => setMode(e.target.value as "now" | "later")}><option value="now">As soon as possible</option><option value="later">At a set time</option></Select>
      </Field>
      {mode === "later" && <Field label="Send at" name="at" required><Input type="datetime-local" required value={at} onChange={(e) => setAt(e.target.value)} /></Field>}
    </FormDialog>
  );
}

export function CampaignDetailScreen({ id }: { id: string }) {
  const { can } = useShell();
  const detail = useQuery<Detail>(`/api/growth/campaigns/${id}`);
  const coupons = useQuery<CouponRow[]>("/api/growth/coupons");
  const act = useAction();
  const [dialog, setDialog] = useState<"edit" | "schedule" | "cancel" | "hand" | null>(null);
  const status = detail.data?.campaign.status;
  useEffect(() => {
    if (status !== "SCHEDULED" && status !== "SENDING") return;
    // Background refresh while it sends: watching a campaign is not activity for the idle timeout.
    const t = setInterval(() => {
      api<Detail>(`/api/growth/campaigns/${id}`, { headers: { [BACKGROUND_HEADER]: "1" } }).then((d) => detail.setData(() => d)).catch(() => undefined);
    }, 8000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);
  if (detail.loading && !detail.data) return <LoadingState />;
  if (detail.error && !detail.data) return <ErrorState error={detail.error} onRetry={detail.reload} />;
  if (!detail.data) return null;
  const { campaign: c, recipients, skippedBecause, deliveries, results } = detail.data;
  const coupon = coupons.data?.find((x) => x.id === c.couponId);
  const sum = (o: Record<string, number>) => Object.values(o).reduce((a, b) => a + b, 0);
  return (
    <>
      <PageHeader title={c.name} back={{ href: "/customers/campaigns", label: "Campaigns" }} badge={<Badge tone={STATUS_TONE[c.status] ?? "neutral"}>{statusLabel(c.status)}</Badge>}
        subtitle={`${channelLabel(c.channel)} · ${audienceSummary(c.audience)}`}
        actions={can("growth.manage") && (
          <>
            {c.status === "DRAFT" && <Button onClick={() => setDialog("edit")}><Icon name="edit" /> Edit</Button>}
            {c.status === "DRAFT" && c.channel === "WHATSAPP" && <Button variant="primary" onClick={() => setDialog("hand")}><Icon name="send" /> Send from my WhatsApp…</Button>}
            {c.status === "DRAFT" && <Button variant={c.channel === "WHATSAPP" ? "secondary" : "primary"} onClick={() => setDialog("schedule")}><Icon name="send" /> {c.channel === "WHATSAPP" ? "Send automatically…" : "Send…"}</Button>}
            {["DRAFT", "SCHEDULED", "SENDING", "HAND_SENDING"].includes(c.status) && <Button variant="danger" onClick={() => setDialog("cancel")}>Cancel campaign</Button>}
          </>
        )} />
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Guests" value={c.recipientCount || "—"} hint={c.recipientCount ? undefined : "Counted when sending starts"} />
        <Stat label="Sent" value={recipients.SENT ?? 0} tone={recipients.SENT ? "ok" : undefined} />
        <Stat label="Waiting" value={recipients.QUEUED ?? 0} hint={c.status === "SENDING" ? "Sent in batches; quiet hours wait for the morning" : undefined} />
        <Stat label="Skipped" value={recipients.SKIPPED ?? 0} tone={recipients.SKIPPED ? "bad" : undefined} />
      </div>
      {c.channel === "WHATSAPP" && c.startedAt && !c.scheduledAt && <HandSendPanel campaignId={c.id} canSend={can("growth.manage")} onChange={() => detail.reload()} />}
      {results && c.status !== "DRAFT" && <ResultsCard r={results} hasCoupon={Boolean(c.couponId)} />}
      <div className="grid gap-4 lg:grid-cols-[1fr_22rem]">
        <Card title="Message">
          <p className="whitespace-pre-wrap rounded-md bg-paper-warm p-3 text-sm text-ink-900">{c.body}</p>
          <p className="mt-2 text-xs text-ink-500">An unsubscribe link is added to every message when it is sent.</p>
          <div className="mt-4"><Details cols={2} items={[["Coupon", coupon ? `${coupon.code} — ${coupon.name}` : c.couponId ? "Removed" : "None"], ["Scheduled for", formatDateTime(c.scheduledAt)], ["Started", formatDateTime(c.startedAt)], ["Finished", formatDateTime(c.completedAt)]]} /></div>
        </Card>
        <Card title="Outcome">
          {skippedBecause.length ? (
            <>
              <p className="eyebrow mb-1">Why guests were skipped</p>
              <ul className="mb-3 space-y-1 text-sm">{skippedBecause.map((s) => <li key={s.reason} className="flex justify-between gap-3"><span>{s.reason || "No reason recorded"}</span><span className="tabular-nums text-ink-500">{s.count}</span></li>)}</ul>
            </>
          ) : null}
          <p className="eyebrow mb-1">Delivery to the provider</p>
          {sum(deliveries) ? <ul className="space-y-1 text-sm">{Object.entries(deliveries).map(([k, v]) => <li key={k} className="flex justify-between gap-3"><span>{humanize(k)}</span><span className="tabular-nums text-ink-500">{v}</span></li>)}</ul> : <p className="text-sm text-ink-500">Nothing handed over yet.</p>}
        </Card>
      </div>
      {dialog === "edit" && <CampaignDialog campaign={c} onClose={() => setDialog(null)} onDone={() => detail.reload()} />}
      {dialog === "schedule" && <ScheduleDialog campaign={c} onClose={() => setDialog(null)} onDone={() => detail.reload()} />}
      {dialog === "hand" && <HandSendStartDialog campaign={c} onClose={() => setDialog(null)} onDone={() => detail.reload()} />}
      {dialog === "cancel" && (
        <Dialog open onClose={() => setDialog(null)} title="Cancel this campaign?" size="sm"
          footer={<><Button onClick={() => setDialog(null)}>Keep it</Button><Button variant="danger" loading={act.busy} onClick={() => void act.run(async () => { await api(`/api/growth/campaigns/${c.id}/cancel`, { method: "POST", body: {} }); setDialog(null); detail.reload(); }, { success: "Campaign cancelled" })}>Cancel campaign</Button></>}>
          <p className="text-sm text-ink-700">Guests who have not been written to yet are dropped. Messages already sent stay sent.</p>
        </Dialog>
      )}
      <p className="mt-4 text-sm text-ink-500">Guests&apos; own preferences are on <Link className="text-brand-600 underline underline-offset-2 hover:no-underline" href="/customers">their profiles</Link>.</p>
    </>
  );
}

// ---------------------------------------------------------------- sent from the owner's own WhatsApp

type HandRow = { recipientId: string; customerId: string; name: string; phone: string; status: string; link: string | null; blocked: string | null };
type HandList = {
  status: string; dailyLimit: number; sentLast24h: number; quietHours: { now: boolean; start: number; end: number };
  counts: Record<string, number>; waiting: HandRow[]; recentlySent: HandRow[];
};

function HandSendStartDialog({ campaign, onClose, onDone }: { campaign: CampaignRow; onClose: () => void; onDone: () => void }) {
  return (
    <FormDialog open onClose={onClose} title="Send from your own WhatsApp" submitLabel="Prepare the list"
      description="RESTORA lists the guests who agreed to WhatsApp offers, each with the message already written. You tap a guest, WhatsApp opens on this phone or computer, and you press Send there. No WhatsApp provider or charges are involved."
      onSubmit={() => api(`/api/growth/campaigns/${campaign.id}/hand-send`, { method: "POST", body: {} })} onDone={onDone}>
      <ul className="list-disc space-y-1 pl-5 text-sm text-ink-700">
        <li>Use the WhatsApp (or WhatsApp Business) app on the restaurant&apos;s number.</li>
        <li>At most 50 guests in any 24 hours, nobody during quiet hours, and each guest at most the weekly limit: many messages to people who have not saved your number can get it blocked by WhatsApp.</li>
        <li>Every message ends with an unsubscribe link.</li>
      </ul>
    </FormDialog>
  );
}

export function HandSendPanel({ campaignId, canSend, onChange }: { campaignId: string; canSend: boolean; onChange: () => void }) {
  const list = useQuery<HandList>(canSend ? `/api/growth/campaigns/${campaignId}/hand-send` : null);
  const act = useAction();
  const [finishing, setFinishing] = useState(false);
  /** Opened just now, not yet confirmed by the server: hidden from the waiting list straight away. */
  const [openedNow, setOpenedNow] = useState<Set<string>>(new Set());
  if (!canSend) return null;
  if (list.loading && !list.data) return <Card title="Send from your WhatsApp" className="mb-4"><LoadingState /></Card>;
  if (list.error && !list.data) return <Card title="Send from your WhatsApp" className="mb-4"><ErrorState error={list.error} onRetry={list.reload} /></Card>;
  if (!list.data) return null;
  const d = list.data;
  const active = d.status === "HAND_SENDING";
  const refresh = () => { list.reload(); onChange(); };
  const post = (path: string, success?: string) => act.run(async () => { await api(`/api/growth/campaigns/${campaignId}/hand-send/${path}`, { method: "POST", body: {} }); refresh(); }, { success });
  // The link opens WhatsApp (new tab or the app); the guest is marked sent at the same moment ("Did not send" undoes it).
  const opened = (r: HandRow) => {
    setOpenedNow((s) => new Set(s).add(r.recipientId));
    const settle = () => { setOpenedNow((s) => { const n = new Set(s); n.delete(r.recipientId); return n; }); refresh(); };
    void api(`/api/growth/campaigns/${campaignId}/hand-send/${r.recipientId}/sent`, { method: "POST", body: {} }).then(settle, settle);
  };
  const left = Math.max(0, d.dailyLimit - d.sentLast24h);
  return (
    <Card title="Send from your WhatsApp" className="mb-4"
      actions={active ? <Button size="sm" onClick={() => setFinishing(true)}>Finish campaign</Button> : undefined}>
      <p className="mb-3 text-sm text-ink-700" role="status" aria-live="polite">
        <strong className="text-ink-900">{d.counts.SENT ?? 0}</strong> sent · <strong className="text-ink-900">{d.counts.QUEUED ?? 0}</strong> waiting · {d.counts.SKIPPED ?? 0} left out
        <span className="text-ink-500"> · {left} of {d.dailyLimit} WhatsApp messages left for the last 24 hours</span>
      </p>
      {active && d.quietHours.now && <p className="mb-3 rounded-md bg-paper-warm p-2 text-sm text-ink-700">Quiet hours ({d.quietHours.start}:00 to {d.quietHours.end}:00): guests are not messaged at night. Come back in the morning.</p>}
      <LimitMeter used={d.sentLast24h + openedNow.size} limit={d.dailyLimit} />
      {active && (d.waiting.length ? (
        <ul className="divide-y divide-ink-100" aria-label="Guests waiting">
          {d.waiting.filter((r) => !openedNow.has(r.recipientId)).map((r) => (
            <li key={r.recipientId} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span className="min-w-0">
                <span className="font-medium text-ink-900">{r.name}</span> <span className="tabular-nums text-ink-500">{r.phone}</span>
                {r.blocked && <span className="block text-xs text-ink-500">{r.blocked}</span>}
              </span>
              <span className="flex gap-3">
                {r.link && (
                  <a href={r.link} target="_blank" rel="noopener noreferrer" onClick={() => opened(r)}
                    className="inline-flex h-8 items-center gap-2 rounded-md bg-action-success px-2.5 text-sm font-semibold text-white hover:bg-action-success-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500">
                    <Icon name="send" /> Open in WhatsApp<span className="sr-only"> for {r.name}</span>
                  </a>
                )}
                <Button size="sm" variant="ghost" disabled={act.busy} onClick={() => void post(`${r.recipientId}/skip`)}>Leave out<span className="sr-only"> {r.name}</span></Button>
              </span>
            </li>
          ))}
        </ul>
      ) : <p className="text-sm text-ink-500">Nobody is waiting. Finish the campaign when you are done.</p>)}
      {d.recentlySent.length > 0 && (
        <>
          <p className="eyebrow mb-1 mt-4">Marked sent</p>
          <ul className="divide-y divide-ink-100" aria-label="Guests marked sent">
            {d.recentlySent.map((r) => (
              <li key={r.recipientId} className="flex items-center justify-between gap-2 py-1.5 text-sm">
                <span><span className="text-ink-900">{r.name}</span> <span className="tabular-nums text-ink-500">{r.phone}</span></span>
                {active && <Button size="sm" variant="ghost" disabled={act.busy} onClick={() => void post(`${r.recipientId}/undo`, "Put back in the list")}>Did not send<span className="sr-only"> to {r.name}</span></Button>}
              </li>
            ))}
          </ul>
        </>
      )}
      {finishing && (
        <Dialog open onClose={() => setFinishing(false)} title="Finish this campaign?" size="sm"
          footer={<><Button onClick={() => setFinishing(false)}>Keep sending</Button><Button variant="primary" loading={act.busy} onClick={() => void act.run(async () => { await api(`/api/growth/campaigns/${campaignId}/hand-send/finish`, { method: "POST", body: {} }); setFinishing(false); refresh(); }, { success: "Campaign finished" })}>Finish</Button></>}>
          <p className="text-sm text-ink-700">Guests still waiting ({d.counts.QUEUED ?? 0}) are left out of this campaign.</p>
        </Dialog>
      )}
    </Card>
  );
}

/** A guest sent "please send me your offers" to the restaurant's WhatsApp (the QR on the bill): add them to the list. */
function WhatsAppJoinDialog({ onClose }: { onClose: () => void }) {
  const [phone, setPhone] = useState("");
  const [name, setName] = useState("");
  return (
    <FormDialog open onClose={onClose} title="Guest messaged us on WhatsApp" submitLabel="Add to WhatsApp offers"
      description="When a guest messages your WhatsApp asking for offers (for example from the QR code on the bill), their message is their yes. Enter the number it came from."
      onSubmit={() => api<{ name: string; created: boolean; alreadyAgreed: boolean }>("/api/growth/whatsapp-joins", { method: "POST", body: { phone: phone.trim(), ...(name.trim() ? { name: name.trim() } : {}) } })}
      onDone={onClose}>
      <Field label="Their WhatsApp number" name="phone" required hint="As shown in WhatsApp, e.g. +91 98765 43210">
        <Input inputMode="tel" required minLength={6} maxLength={24} value={phone} onChange={(e) => setPhone(e.target.value)} />
      </Field>
      <Field label="Name" name="name" hint="Only used for a new guest; an existing guest keeps their name">
        <Input maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
    </FormDialog>
  );
}

/** How much of the daily WhatsApp allowance is used: a thin bar, amber near the limit (readable at a glance). */
function LimitMeter({ used, limit }: { used: number; limit: number }) {
  const pct = Math.min(100, Math.round((used / Math.max(1, limit)) * 100));
  return (
    <div className="mb-3 h-1.5 w-full overflow-hidden rounded-full bg-ink-100" role="meter" aria-label="WhatsApp messages used in the last 24 hours" aria-valuemin={0} aria-valuemax={limit} aria-valuenow={used}>
      <div className={`h-full rounded-full ${pct >= 90 ? "bg-bad-500" : pct >= 70 ? "bg-warn-500" : "bg-ok-500"}`} style={{ width: `${pct}%` }} />
    </div>
  );
}

// ---------------------------------------------------------------- today's WhatsApp list (whatsappDaily.ts)

type DailyKind = "THANKYOU" | "BIRTHDAY" | "ANNIVERSARY" | "WINBACK";
type DailyItem = { kind: DailyKind; customerId: string; name: string; phone: string; link: string | null; blocked: string | null };
type DailyList = { dailyLimit: number; sentLast24h: number; quietHours: { now: boolean; start: number; end: number }; items: DailyItem[]; done: Array<{ kind: DailyKind; customerId: string; name: string }> };
const DAILY_LABEL: Record<DailyKind, string> = { THANKYOU: "Thank you, first visit", BIRTHDAY: "Birthday today", ANNIVERSARY: "Anniversary today", WINBACK: "We miss you" };

/** Personal messages worth sending today, one tap each from the restaurant's own WhatsApp. */
export function TodayWhatsAppCard() {
  const list = useQuery<DailyList>("/api/growth/whatsapp-today");
  const act = useAction();
  const [openedNow, setOpenedNow] = useState<Set<string>>(new Set());
  // A placeholder of the same height while loading, so the campaign list below does not jump (no layout shift).
  if (list.loading && !list.data) return <Card title="Today on WhatsApp" className="mb-4"><div className="h-12 animate-pulse rounded-md bg-ink-100" aria-hidden /><span className="sr-only">Loading today&apos;s list</span></Card>;
  if (list.error && !list.data) return null;
  const d = list.data;
  if (!d || (!d.items.length && !d.done.length)) {
    return (
      <Card title="Today on WhatsApp" className="mb-4">
        <p className="text-sm text-ink-500">Nobody to message today. First-time guests, birthdays, anniversaries and guests you have not seen for a while appear here each day.</p>
      </Card>
    );
  }
  const opened = (r: DailyItem) => {
    const k = `${r.kind}:${r.customerId}`;
    setOpenedNow((s) => new Set(s).add(k));
    const settle = () => { setOpenedNow((s) => { const n = new Set(s); n.delete(k); return n; }); list.reload(); };
    void api("/api/growth/whatsapp-today/sent", { method: "POST", body: { kind: r.kind, customerId: r.customerId } }).then(settle, settle);
  };
  const left = Math.max(0, d.dailyLimit - d.sentLast24h);
  return (
    <Card title="Today on WhatsApp" className="mb-4">
      <p className="mb-2 text-sm text-ink-600" role="status" aria-live="polite">
        {d.items.length} to send · {d.done.length} sent · {left} of {d.dailyLimit} WhatsApp messages left for the last 24 hours
      </p>
      {d.quietHours.now && <p className="mb-2 rounded-md bg-paper-warm p-2 text-sm text-ink-700">Quiet hours ({d.quietHours.start}:00 to {d.quietHours.end}:00): send these in the morning.</p>}
      {d.items.length > 0 && (
        <ul className="divide-y divide-ink-100" aria-label="To send today">
          {d.items.filter((r) => !openedNow.has(`${r.kind}:${r.customerId}`)).map((r) => (
            <li key={`${r.kind}:${r.customerId}`} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span className="min-w-0">
                <Badge tone={r.kind === "THANKYOU" ? "info" : r.kind === "WINBACK" ? "warn" : "brand"}>{DAILY_LABEL[r.kind]}</Badge>{" "}
                <span className="font-medium text-ink-900">{r.name}</span> <span className="tabular-nums text-ink-500">{r.phone}</span>
                {r.blocked && <span className="block text-xs text-ink-500">{r.blocked}</span>}
              </span>
              {r.link && (
                <a href={r.link} target="_blank" rel="noopener noreferrer" onClick={() => opened(r)}
                  className="inline-flex h-8 items-center gap-2 rounded-md bg-action-success px-2.5 text-sm font-semibold text-white hover:bg-action-success-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500">
                  <Icon name="send" /> Open in WhatsApp<span className="sr-only"> for {r.name}</span>
                </a>
              )}
            </li>
          ))}
        </ul>
      )}
      {d.done.length > 0 && (
        <>
          <p className="eyebrow mb-1 mt-3">Sent today</p>
          <ul className="divide-y divide-ink-100" aria-label="Sent today">
            {d.done.map((r) => (
              <li key={`${r.kind}:${r.customerId}`} className="flex items-center justify-between gap-2 py-1.5 text-sm">
                <span><span className="text-ink-500">{DAILY_LABEL[r.kind]}:</span> {r.name}</span>
                <Button size="sm" variant="ghost" disabled={act.busy} onClick={() => void act.run(async () => { await api("/api/growth/whatsapp-today/undo", { method: "POST", body: { kind: r.kind, customerId: r.customerId } }); list.reload(); }, { success: "Put back in the list" })}>
                  Did not send<span className="sr-only"> to {r.name}</span>
                </Button>
              </li>
            ))}
          </ul>
        </>
      )}
    </Card>
  );
}

type Results = { windowDays: number; messaged: number; cameBack: number; revenue: number; couponUses: number; couponDiscount: number; measuring: boolean };

/** Did it work: guests who came back within the window after their message, from bills. */
function ResultsCard({ r, hasCoupon }: { r: Results; hasCoupon: boolean }) {
  const inr = formatMoney;
  const pct = r.messaged ? Math.round((r.cameBack / r.messaged) * 100) : 0;
  return (
    <Card title="Results" className="mb-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label={`Came back within ${r.windowDays} days`} value={r.messaged ? `${r.cameBack} of ${r.messaged}` : "—"} hint={r.messaged ? `${pct}% of guests messaged` : "Nobody messaged yet"} tone={r.cameBack ? "ok" : undefined} />
        <Stat label="Their bills" value={inr(r.revenue)} />
        {hasCoupon && <Stat label="Used the coupon" value={r.couponUses} hint={r.couponUses ? `${inr(r.couponDiscount)} discount given` : undefined} />}
      </div>
      <p className="mt-2 text-xs text-ink-500">
        Counted from paid bills that carry the guest&apos;s name{r.measuring ? `; still counting until ${r.windowDays} days after the last message` : ""}. A guest who came back without giving their number is not counted.
      </p>
    </Card>
  );
}
