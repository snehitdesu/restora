"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { Icon, type IconName } from "@/components/ui/Icon";
import { Badge } from "@/components/ui/Badge";
import { humanize } from "@/lib/format";
import type { Trend } from "@/lib/trend";

export type { Trend };

/** Screen title row: optional back link, title, subtitle, actions. */
export function PageHeader({ title, subtitle, back, actions, badge }: { title: ReactNode; subtitle?: ReactNode; back?: { href: string; label: string }; actions?: ReactNode; badge?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        {back && (
          <Link href={back.href} className="mb-1 inline-flex items-center gap-1 text-sm font-medium text-ink-500 transition-colors hover:text-brand-600">
            <Icon name="chevronLeft" /> {back.label}
          </Link>
        )}
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="font-display text-[1.7rem] font-semibold leading-[1.15] text-ink-900 sm:text-[1.9rem]">{title}</h1>
          {badge}
        </div>
        {subtitle && <p className="mt-1 max-w-3xl text-[0.9375rem] text-ink-700">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

/** Link-based tabs for sibling screens. */
export function SubNav({ items, label }: { items: Array<{ href: string; label: string; hidden?: boolean }>; label: string }) {
  const pathname = usePathname();
  const visible = items.filter((i) => !i.hidden);
  if (visible.length < 2) return null;
  return (
    <nav aria-label={label} className="mb-5 flex w-fit max-w-full gap-1 overflow-x-auto overflow-y-hidden rounded-xl bg-ink-100 p-1 shadow-[inset_0_1px_2px_rgba(28,22,18,0.06)]">
      {visible.map((i) => {
        const active = pathname === i.href;
        return (
          <Link key={i.href} href={i.href} aria-current={active ? "page" : undefined} className={`whitespace-nowrap rounded-lg px-3 py-1.5 text-sm transition-colors ${active ? "bg-paper font-semibold text-ink-900 shadow-card" : "font-medium text-ink-600 hover:bg-paper/60 hover:text-ink-900"}`}>
            {i.label}
          </Link>
        );
      })}
    </nav>
  );
}

/** In-page tabs (state-based). */
export function Tabs<T extends string>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: Array<{ value: T; label: string; hidden?: boolean }>; label: string }) {
  return (
    <div role="tablist" aria-label={label} className="mb-4 flex w-fit max-w-full gap-1 overflow-x-auto overflow-y-hidden rounded-xl bg-ink-100 p-1 shadow-[inset_0_1px_2px_rgba(28,22,18,0.06)]">
      {options.filter((o) => !o.hidden).map((o) => (
        <button key={o.value} type="button" role="tab" aria-selected={value === o.value} onClick={() => onChange(o.value)} className={`whitespace-nowrap rounded-lg px-3 py-1.5 text-sm transition-colors ${value === o.value ? "bg-paper font-semibold text-ink-900 shadow-card" : "font-medium text-ink-600 hover:bg-paper/60 hover:text-ink-900"}`}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Card({ title, actions, children, className = "", bodyClassName = "p-4" }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; bodyClassName?: string }) {
  return (
    <section className={`rounded-xl border border-ink-200/70 bg-paper shadow-card ${className}`}>
      {(title || actions) && (
        <div className="flex items-center justify-between gap-2 border-b border-ink-200/70 px-4 py-3">
          {title && <h2 className="text-[1.02rem] font-semibold text-ink-900">{title}</h2>}
          {actions && <div className="flex items-center gap-2">{actions}</div>}
        </div>
      )}
      <div className={bodyClassName}>{children}</div>
    </section>
  );
}

/**
 * Bento tile: one fact per raised card, laid out in a grid (item details, summaries). `emphasis` makes the value large
 * (prices, totals); `wide` spans the full row on every screen size (descriptions, notes).
 */
export function BentoTile({ label, children, emphasis = false, wide = false, className = "" }: { label: ReactNode; children: ReactNode; emphasis?: boolean; wide?: boolean; className?: string }) {
  return (
    <div className={`min-w-0 rounded-xl border border-ink-200/70 bg-paper p-4 shadow-card ${wide ? "col-span-full" : ""} ${className}`}>
      <dt className="eyebrow">{label}</dt>
      <dd className={`mt-1.5 break-words text-ink-900 ${emphasis ? "font-display text-[1.6rem] font-semibold leading-8 tabular-nums" : "text-sm font-medium"}`}>{children ?? "\u2014"}</dd>
    </div>
  );
}

/** Grid wrapper for BentoTile (a description list, so label / value pairs stay associated for screen readers). */
export function BentoGrid({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <dl className={`grid grid-cols-2 gap-3 md:grid-cols-4 ${className}`}>{children}</dl>;
}

/** Label / value grid for detail views. */
export function Details({ items, cols = 3 }: { items: Array<[ReactNode, ReactNode] | null | false>; cols?: 2 | 3 | 4 }) {
  const grid = cols === 2 ? "sm:grid-cols-2" : cols === 4 ? "sm:grid-cols-2 lg:grid-cols-4" : "sm:grid-cols-3";
  return (
    <dl className={`grid grid-cols-1 gap-x-6 gap-y-4 ${grid}`}>
      {items.filter(Boolean).map((it, i) => {
        const [k, v] = it as [ReactNode, ReactNode];
        return (
          <div key={i} className="min-w-0">
            <dt className="eyebrow">{k}</dt>
            <dd className="mt-1 break-words text-sm text-ink-900">{v ?? "—"}</dd>
          </div>
        );
      })}
    </dl>
  );
}

export function Stat({ label, value, hint, tone, info }: { label: string; value: ReactNode; hint?: ReactNode; tone?: "bad" | "ok"; info?: string }) {
  return (
    <div className="rounded-xl border border-ink-200/70 bg-paper p-4 shadow-card">
      <p className="eyebrow flex items-center gap-1">{label}{info && <InfoTip text={info} label={`About ${label}`} />}</p>
      <p className={`mt-1.5 font-display text-[1.65rem] font-semibold tabular-nums leading-8 ${tone === "bad" ? "text-bad-600" : tone === "ok" ? "text-ok-600" : "text-ink-900"}`}>{value}</p>
      {hint && <p className="mt-1 text-xs text-ink-500">{hint}</p>}
    </div>
  );
}

type MetricTone = "brand" | "accent" | "neutral" | "ok" | "warn" | "bad";
const METRIC_ACCENT: Record<MetricTone, string> = {
  brand: "before:bg-brand-500",
  accent: "before:bg-vanilla-300",
  neutral: "before:bg-ink-300",
  ok: "before:bg-ok-500",
  warn: "before:bg-warn-500",
  bad: "before:bg-bad-500",
};
const METRIC_ICON: Record<MetricTone, string> = {
  brand: "bg-brand-50 text-brand-600",
  accent: "bg-vanilla-100 text-vanilla-700",
  neutral: "bg-ink-100 text-ink-600",
  ok: "bg-ok-50 text-ok-600",
  warn: "bg-warn-50 text-warn-600",
  bad: "bg-bad-50 text-bad-600",
};

/**
 * Dashboard KPI card with a left accent rail, optional icon and emphasis.
 * `emphasis` lifts a primary metric above supporting ones.
 */

/** Small pill beside a KPI: arrow + change; green when the change is good news, red when bad, grey when flat. */
export function TrendBadge({ trend }: { trend: Trend }) {
  const tone = trend.direction === "flat" ? "bg-ink-100 text-ink-700" : trend.good ? "bg-ok-50 text-ok-700" : "bg-bad-50 text-bad-700";
  const arrow = trend.direction === "up" ? "\u2191" : trend.direction === "down" ? "\u2193" : "\u2192";
  return (
    <span className={`inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[11px] font-bold tabular-nums ${tone}`} data-trend={trend.direction}>
      <span aria-hidden>{arrow}</span>
      <span aria-hidden>{trend.label}</span>
      <span className="sr-only">{trend.srLabel}</span>
    </span>
  );
}

/** `info`: what the figure means (UI pass 6): an ⓘ button, or on a linked card (a button cannot sit inside a link) the card's tooltip. */
export function MetricCard({ label, value, hint, icon, tone = "neutral", emphasis = false, href, trend, info }: { label: string; value: ReactNode; hint?: ReactNode; icon?: IconName; tone?: MetricTone; emphasis?: boolean; href?: string; trend?: Trend; info?: string }) {
  const body = (
    <div
      className={`relative h-full overflow-hidden rounded-xl border bg-paper p-4 transition-[box-shadow,transform] before:absolute before:inset-y-0 before:left-0 before:w-1 before:content-[''] ${METRIC_ACCENT[tone]} ${emphasis ? "border-brand-200 shadow-raised sm:p-5" : "border-ink-200/70 shadow-card"} ${href ? "hover:-translate-y-px hover:shadow-raised" : ""}`}
    >
      <header className="flex items-start justify-between gap-3 pl-1.5">
        <p className="eyebrow flex items-center gap-1">{label}{info && !href && <InfoTip text={info} label={`About ${label}`} />}</p>
        {icon && (
          <span className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md ${METRIC_ICON[tone]}`}>
            <Icon name={icon} className="h-4 w-4" />
          </span>
        )}
      </header>
      <div className="mt-1.5 flex flex-wrap items-baseline gap-x-2 gap-y-1 pl-1.5">
        <p className={`font-display font-semibold tabular-nums text-ink-900 ${emphasis ? "text-[2.1rem] leading-[2.4rem]" : "text-[1.65rem] leading-8"}`}>{value}</p>
        {trend && <TrendBadge trend={trend} />}
      </div>
      {hint && <p className="mt-1 pl-1.5 text-xs text-ink-600">{hint}</p>}
    </div>
  );
  return href ? (
    <Link href={href} title={info} className="block h-full rounded-xl outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500">
      {body}
    </Link>
  ) : (
    body
  );
}

const TONE: Record<string, "neutral" | "info" | "brand" | "accent" | "ok" | "warn" | "bad"> = {
  // generic lifecycle
  DRAFT: "neutral", OPEN: "info", PENDING: "warn", SUBMITTED: "warn", APPROVED: "ok", POSTED: "ok", COMPLETED: "ok", CLOSED: "neutral", CANCELLED: "neutral",
  // procurement
  ORDERED: "info", PARTIAL: "warn", RECEIVED: "ok", BILLED: "info", PAID: "ok",
  // stock
  DISPATCHED: "info", ISSUED: "ok", COUNTING: "info", REVIEW: "warn", IN_PROGRESS: "info",
  // payments / jobs
  SUCCESS: "ok", FAILED: "bad", REFUNDED: "warn", RUNNING: "info",
  // recipes
  ARCHIVED: "neutral",
  // reservations / waitlist
  BOOKED: "info", CONFIRMED: "ok", SEATED: "info", NO_SHOW: "bad", WAITING: "warn", ARRIVED: "info", LEFT: "neutral",
  // anomalies
  ACKNOWLEDGED: "warn", RESOLVED: "ok", DISMISSED: "neutral", LOW: "neutral", MEDIUM: "warn", HIGH: "bad", CRITICAL: "bad",
  // tables
  AVAILABLE: "ok", OCCUPIED: "info", ORDERING: "info", PREPARING: "info", READY: "ok", BILL_REQUESTED: "warn", RESERVED: "warn", CLEANING: "neutral",
  // staff
  PRESENT: "ok", LATE: "warn", ABSENT: "bad", LEAVE: "neutral", REJECTED: "bad", DONE: "ok", VERIFIED: "ok",
  ACTIVE: "ok", INACTIVE: "neutral",
};

/** Consistent status badge for any workflow status string. */
export function StatusBadge({ status }: { status: string | null | undefined }) {
  if (!status) return <span className="text-ink-500">—</span>;
  return <Badge dot tone={TONE[status] ?? "neutral"}>{humanize(status)}</Badge>;
}

export function ActiveBadge({ active }: { active: boolean }) {
  return <StatusBadge status={active ? "ACTIVE" : "INACTIVE"} />;
}

/**
 * An ⓘ next to a figure (UI phase 1): what the number means, on hover, on keyboard focus and on tap. The text is also
 * the button's accessible description, so screen readers read it.
 */
export function InfoTip({ text, label = "What is this?" }: { text: string; label?: string }) {
  return (
    <span className="group/tip relative inline-flex">
      <button type="button" aria-label={label} title={text}
        className="inline-flex h-6 w-6 items-center justify-center rounded-full text-ink-400 hover:text-ink-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500">
        <svg aria-hidden viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2}><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" strokeLinecap="round" /></svg>
      </button>
      <span role="tooltip" className="pointer-events-none absolute left-1/2 top-full z-30 mt-1 hidden w-64 -translate-x-1/2 rounded-lg bg-ink-900 px-3 py-2 text-xs font-normal normal-case leading-snug tracking-normal text-white shadow-pop group-focus-within/tip:block group-hover/tip:block">
        {text}
      </span>
    </span>
  );
}

/**
 * The one card for figures and charts (UI phase 1, the pattern of the reference POS): a title with an ⓘ, its own period
 * choice and a refresh button in the corner, then the content. Empty / loading / error states go inside `children`.
 */
export function DataCard<P extends string>({ title, info, period, onRefresh, refreshing = false, actions, children, className = "" }: {
  title: ReactNode;
  info?: string;
  period?: { value: P; onChange: (p: P) => void; options: Array<{ value: P; label: string }> };
  onRefresh?: () => void;
  refreshing?: boolean;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`flex flex-col rounded-xl border border-ink-200/70 bg-paper shadow-card ${className}`}>
      <header className="flex flex-wrap items-center gap-2 border-b border-ink-100 px-4 py-2.5">
        <h2 className="flex min-w-0 items-center gap-1 text-sm font-semibold text-ink-900">{title}{info && <InfoTip text={info} label={`About ${typeof title === "string" ? title : "this figure"}`} />}</h2>
        <div className="ml-auto flex items-center gap-1.5">
          {actions}
          {period && (
            <select aria-label={`Period for ${typeof title === "string" ? title : "this card"}`} value={period.value} onChange={(e) => period.onChange(e.target.value as P)}
              className="h-9 rounded-md border border-ink-300 bg-paper px-2 text-sm text-ink-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500">
              {period.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          )}
          {onRefresh && (
            <button type="button" onClick={onRefresh} disabled={refreshing} aria-label={`Refresh ${typeof title === "string" ? title : "this card"}`}
              className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-ink-300 text-ink-600 hover:bg-ink-100 disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500">
              <svg aria-hidden viewBox="0 0 24 24" className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`} fill="none" stroke="currentColor" strokeWidth={2}><path d="M20 12a8 8 0 1 1-2.34-5.66M20 4v5h-5" strokeLinecap="round" strokeLinejoin="round" /></svg>
            </button>
          )}
        </div>
      </header>
      <div className="flex-1 p-4">{children}</div>
    </section>
  );
}
