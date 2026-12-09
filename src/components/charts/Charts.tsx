"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, ComposedChart, Line, ResponsiveContainer, Scatter, Tooltip, XAxis, YAxis, ZAxis } from "recharts";
import { EmptyState } from "@/components/ui/States";
import { formatMoney } from "@/lib/format";

/**
 * Theme-aware recharts wrappers (Owner spec: dashboard + analytics charts with empty states).
 *
 * - Colours come from the live CSS variables (src/theme/palette.ts), re-read when the Sun/Moon toggle flips
 *   data-theme, so a chart is never left in daylight colours on the evening canvas.
 * - Every chart is a figure with a plain-language summary for screen readers; the numbers stay available in the
 *   table next to it (charts here are a reading aid, not the only source).
 * - No data, or only zeros: an empty state instead of a flat line that looks like a bug.
 * - Reduced motion: no animation.
 */

type ChartColors = { brand: string; brandSoft: string; brandMid: string; ok: string; info: string; warn: string; grid: string; axis: string; card: string; text: string; dark: boolean };

function readColors(): ChartColors {
  const css = getComputedStyle(document.documentElement);
  const v = (name: string, alpha = 1) => `rgb(${css.getPropertyValue(name).trim() || "0 0 0"} / ${alpha})`;
  return {
    brand: v("--c-brand-500"),
    brandSoft: v("--c-brand-500", 0.18),
    brandMid: v("--c-brand-500", 0.55),
    ok: v("--c-ok-500"),
    info: v("--c-info-500"),
    warn: v("--c-warn-500"),
    grid: v("--c-ink-200", 0.7),
    axis: v("--c-ink-500"),
    card: v("--c-paper"),
    text: v("--c-ink-900"),
    // The evening canvas: the card colour is dark (palette.ts paper #1C1917 against #FFFFFF by day).
    dark: (css.getPropertyValue("--c-paper").trim() || "255 255 255").split(/\s+/).map(Number).reduce((a, b) => a + b, 0) < 384,
  };
}

function useChartColors(): ChartColors | null {
  const [colors, setColors] = useState<ChartColors | null>(null);
  useEffect(() => {
    setColors(readColors());
    const obs = new MutationObserver(() => setColors(readColors()));
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => obs.disconnect();
  }, []);
  return colors;
}

function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReduced(mq.matches);
    const on = (e: MediaQueryListEvent) => setReduced(e.matches);
    mq.addEventListener?.("change", on);
    return () => mq.removeEventListener?.("change", on);
  }, []);
  return reduced;
}

/** ResponsiveContainer needs ResizeObserver (absent in some test DOMs and very old webviews): render the summary only. */
const canMeasure = () => typeof window !== "undefined" && typeof window.ResizeObserver === "function";

function Frame({ summary, height, children, testId }: { summary: string; height: number; children: ReactNode; testId?: string }) {
  const [measurable, setMeasurable] = useState(false);
  useEffect(() => setMeasurable(canMeasure()), []);
  return (
    <figure className="m-0" data-testid={testId}>
      <figcaption className="sr-only">{summary}</figcaption>
      {/* The figcaption is the accessible summary; the drawing is hidden from screen readers, so it must not take
          keyboard focus either (Recharts 3's accessibilityLayer is switched off on every chart below: axe aria-hidden-focus). */}
      <div aria-hidden style={{ height }} className="w-full min-w-0">
        {measurable ? children : null}
      </div>
    </figure>
  );
}

const compactMoney = (n: number) => {
  const abs = Math.abs(n);
  if (abs >= 1e7) return `₹${(n / 1e7).toFixed(1)}Cr`;
  if (abs >= 1e5) return `₹${(n / 1e5).toFixed(1)}L`;
  if (abs >= 1e3) return `₹${(n / 1e3).toFixed(1)}k`;
  return `₹${Math.round(n)}`;
};

function TooltipBox({ title, lines }: { title: string; lines: Array<[string, string]> }) {
  return (
    <div className="rounded-lg border border-ink-200 bg-paper px-3 py-2 text-xs shadow-pop">
      <p className="font-semibold text-ink-900">{title}</p>
      {lines.map(([k, v]) => (
        <p key={k} className="mt-0.5 flex justify-between gap-4 text-ink-700">
          <span>{k}</span>
          <span className="font-semibold tabular-nums text-ink-900">{v}</span>
        </p>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- purchase price history (roadmap G-22)

/**
 * Vendor identity on the price chart: the dataviz reference palette's slots 1-3, validated all-pairs (every point can sit
 * next to any other) on this app's surfaces: light #FFFFFF (CVD ΔE 12.6, normal 23.0; orange and aqua under 3:1, so the
 * history table under the chart is the relief) and dark #1C1917 (CVD 12.8, normal 19.4, all >= 3:1). A fourth vendor and
 * beyond fold into "Other" in the axis grey. Each slot also has its own shape: colour is never the only cue.
 */
const VENDOR_HUES = { light: ["#257de0", "#f47230", "#00b894"], dark: ["#338ced", "#e76624", "#00a888"] } as const;
const VENDOR_SHAPES = ["circle", "square", "triangle", "diamond"] as const;
export const NO_VENDOR = "No vendor recorded";

export type PriceReceipt = { id: string; receivedAt: string; ratePerBase: number; vendor: string | null };
export type PricePoint = { id: string; t: number; rate: number; vendor: string; slot: number };
export type PriceSeries = { points: PricePoint[]; vendors: Array<{ name: string; slot: number }>; first: number; last: number; low: number; high: number; changePct: number | null };

/** The receipts in time order, each vendor in a fixed slot by first appearance (never by rank), the 4th+ as "Other". */
export function priceSeries(receipts: PriceReceipt[]): PriceSeries | null {
  if (receipts.length < 2) return null;
  const sorted = [...receipts].sort((a, b) => a.receivedAt.localeCompare(b.receivedAt) || a.id.localeCompare(b.id));
  const order: string[] = [];
  for (const r of sorted) if (!order.includes(r.vendor ?? NO_VENDOR)) order.push(r.vendor ?? NO_VENDOR);
  const slotOf = (v: string) => Math.min(order.indexOf(v), 3);
  const points = sorted.map((r) => ({ id: r.id, t: Date.parse(r.receivedAt), rate: r.ratePerBase, vendor: r.vendor ?? NO_VENDOR, slot: slotOf(r.vendor ?? NO_VENDOR) }));
  const vendors = order.slice(0, 3).map((name, slot) => ({ name, slot }));
  if (order.length > 3) vendors.push({ name: `Other (${order.length - 3} vendor${order.length - 3 === 1 ? "" : "s"})`, slot: 3 });
  const rates = points.map((p) => p.rate);
  const first = rates[0];
  const last = rates[rates.length - 1];
  return { points, vendors, first, last, low: Math.min(...rates), high: Math.max(...rates), changePct: first > 0 ? Math.round(((last - first) / first) * 1000) / 10 : null };
}

function VendorSwatch({ slot, color }: { slot: number; color?: string }) {
  const shape = VENDOR_SHAPES[slot];
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden className="shrink-0" style={{ color: color ?? "currentColor" }}>
      {shape === "circle" && <circle cx="5" cy="5" r="4.5" fill="currentColor" />}
      {shape === "square" && <rect x="1" y="1" width="8" height="8" fill="currentColor" />}
      {shape === "triangle" && <path d="M5 0.5 L9.5 9.5 L0.5 9.5 Z" fill="currentColor" />}
      {shape === "diamond" && <path d="M5 0 L10 5 L5 10 L0 5 Z" fill="currentColor" />}
    </svg>
  );
}

/** What one material cost per base unit at each receipt, the line in time order and each point marked by vendor. */
export function PriceHistoryChart({ receipts, unit, formatDay, height = 200 }: { receipts: PriceReceipt[]; unit: string; formatDay: (t: number) => string; height?: number }) {
  const colors = useChartColors();
  const reduced = useReducedMotion();
  const s = priceSeries(receipts);
  if (!s) return null;
  const change = s.changePct === null ? "" : ` (${s.changePct > 0 ? "+" : ""}${s.changePct}%)`;
  const summary = `Price per ${unit} over ${s.points.length} receipts: first ${formatMoney(s.first)}, latest ${formatMoney(s.last)}${change}, lowest ${formatMoney(s.low)}, highest ${formatMoney(s.high)}.`;
  const hue = (slot: number) => (!colors ? undefined : slot === 3 ? colors.axis : VENDOR_HUES[colors.dark ? "dark" : "light"][slot]);
  return (
    <div className="mb-3">
      <Frame summary={summary} height={height} testId="price-history-chart">
        {colors && (
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart accessibilityLayer={false} data={s.points} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
              <CartesianGrid stroke={colors.grid} vertical={false} />
              <XAxis dataKey="t" type="number" scale="time" domain={["dataMin", "dataMax"]} tickFormatter={(t: number) => formatDay(t)} tick={{ fill: colors.axis, fontSize: 11 }} tickLine={false} axisLine={{ stroke: colors.grid }} minTickGap={24} />
              <YAxis dataKey="rate" tickFormatter={compactMoney} tick={{ fill: colors.axis, fontSize: 11 }} tickLine={false} axisLine={false} width={56} domain={["auto", "auto"]} />
              <ZAxis range={[80, 80]} />
              <Tooltip
                cursor={{ stroke: colors.axis, strokeDasharray: "3 3" }}
                content={({ active, payload }) => {
                  const p = active ? (payload?.[0]?.payload as PricePoint | undefined) : undefined;
                  return p ? <TooltipBox title={formatDay(p.t)} lines={[["Vendor", p.vendor], [`Per ${unit}`, formatMoney(p.rate)]]} /> : null;
                }}
              />
              <Line dataKey="rate" stroke={colors.axis} strokeWidth={2} dot={false} activeDot={false} isAnimationActive={!reduced} />
              {[0, 1, 2, 3].map((slot) => {
                const pts = s.points.filter((p) => p.slot === slot);
                return pts.length ? <Scatter key={slot} data={pts} dataKey="rate" fill={hue(slot)} shape={VENDOR_SHAPES[slot]} isAnimationActive={!reduced} /> : null;
              })}
            </ComposedChart>
          </ResponsiveContainer>
        )}
      </Frame>
      {s.vendors.length > 1 && (
        <ul aria-label="Vendors on the chart" className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-700">
          {s.vendors.map((v) => (
            <li key={v.name} className="flex items-center gap-1.5"><VendorSwatch slot={v.slot} color={hue(v.slot)} />{v.name}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

export type TrendPoint = { label: string; value: number; orders?: number };

/** Net-sales trend over periods (area). */
export function SalesTrendChart({ points, emptyTitle = "No settled orders in this period", height = 240 }: { points: TrendPoint[]; emptyTitle?: string; height?: number }) {
  const colors = useChartColors();
  const reduced = useReducedMotion();
  if (!points.length || points.every((p) => p.value === 0)) return <EmptyState title={emptyTitle} hint="The chart fills in as orders are settled." icon="chart" />;
  const best = points.reduce((a, b) => (b.value > a.value ? b : a));
  const total = points.reduce((a, p) => a + p.value, 0);
  const summary = `Net sales over ${points.length} periods, ${formatMoney(total)} in total; highest ${formatMoney(best.value)} on ${best.label}.`;
  return (
    <Frame summary={summary} height={height} testId="sales-trend-chart">
      {colors && (
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart accessibilityLayer={false} data={points} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
            <defs>
              <linearGradient id="restora-trend-fill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={colors.brand} stopOpacity={0.28} />
                <stop offset="100%" stopColor={colors.brand} stopOpacity={0.02} />
              </linearGradient>
            </defs>
            <CartesianGrid stroke={colors.grid} vertical={false} />
            <XAxis dataKey="label" tick={{ fill: colors.axis, fontSize: 11 }} tickLine={false} axisLine={{ stroke: colors.grid }} minTickGap={16} />
            <YAxis tickFormatter={compactMoney} tick={{ fill: colors.axis, fontSize: 11 }} tickLine={false} axisLine={false} width={56} />
            <Tooltip
              cursor={{ stroke: colors.axis, strokeDasharray: "3 3" }}
              content={({ active, payload }) => {
                const p = active && payload?.[0]?.payload as TrendPoint | undefined;
                return p ? <TooltipBox title={p.label} lines={[["Net sales", formatMoney(p.value)], ...(p.orders != null ? [["Orders", String(p.orders)] as [string, string]] : [])]} /> : null;
              }}
            />
            <Area type="monotone" dataKey="value" stroke={colors.brand} strokeWidth={2.25} fill="url(#restora-trend-fill)" isAnimationActive={!reduced} dot={points.length <= 14 ? { r: 3, fill: colors.card, stroke: colors.brand, strokeWidth: 2 } : false} activeDot={{ r: 5 }} />
          </AreaChart>
        </ResponsiveContainer>
      )}
    </Frame>
  );
}

export type HourPoint = { hour: number; revenue: number; orders: number };

const hourLabel = (h: number) => `${((h + 11) % 12) + 1}${h < 12 ? "am" : "pm"}`;

/** Sales by hour of the business day (bars); the current / peak hour is highlighted. */
export function HourlySalesChart({ hours, height = 200, emptyTitle = "No settled orders yet today", emptyHint = "Hourly sales appear after the first bill is settled.", period = "today" }: { hours: HourPoint[]; height?: number; emptyTitle?: string; emptyHint?: string; period?: string }) {
  const colors = useChartColors();
  const reduced = useReducedMotion();
  if (!hours.length || hours.every((h) => h.revenue === 0)) return <EmptyState title={emptyTitle} hint={emptyHint} icon="chart" />;
  const peak = hours.reduce((a, b) => (b.revenue > a.revenue ? b : a));
  const summary = `Sales by hour ${period}; busiest hour ${hourLabel(peak.hour)} with ${formatMoney(peak.revenue)} from ${peak.orders} orders.`;
  const data = hours.map((h) => ({ ...h, label: hourLabel(h.hour) }));
  return (
    <Frame summary={summary} height={height} testId="hourly-sales-chart">
      {colors && (
        <ResponsiveContainer width="100%" height="100%">
          <BarChart accessibilityLayer={false} data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid stroke={colors.grid} vertical={false} />
            <XAxis dataKey="label" tick={{ fill: colors.axis, fontSize: 11 }} tickLine={false} axisLine={{ stroke: colors.grid }} interval="preserveStartEnd" />
            <YAxis tickFormatter={compactMoney} tick={{ fill: colors.axis, fontSize: 11 }} tickLine={false} axisLine={false} width={52} />
            <Tooltip
              cursor={{ fill: colors.brandSoft }}
              content={({ active, payload }) => {
                const p = active && (payload?.[0]?.payload as (HourPoint & { label: string }) | undefined);
                return p ? <TooltipBox title={p.label} lines={[["Sales", formatMoney(p.revenue)], ["Orders", String(p.orders)]]} /> : null;
              }}
            />
            <Bar dataKey="revenue" radius={[4, 4, 0, 0]} isAnimationActive={!reduced} maxBarSize={36}>
              {data.map((d) => <Cell key={d.hour} fill={d.hour === peak.hour ? colors.brand : colors.brandMid} />)}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      )}
    </Frame>
  );
}

export type ShareRow = { label: string; value: number };

/** Horizontal bars for a breakdown (payment methods, categories): easier to compare than a pie. */
export function BreakdownChart({ rows, emptyTitle, valueLabel = "Amount", height }: { rows: ShareRow[]; emptyTitle: string; valueLabel?: string; height?: number }) {
  const colors = useChartColors();
  const reduced = useReducedMotion();
  const data = rows.filter((r) => r.value > 0).sort((a, b) => b.value - a.value);
  if (!data.length) return <EmptyState title={emptyTitle} icon="chart" />;
  const total = data.reduce((a, r) => a + r.value, 0);
  const summary = `${valueLabel} by ${data.length} groups: ${data.map((r) => `${r.label} ${formatMoney(r.value)} (${Math.round((r.value / total) * 100)}%)`).join(", ")}.`;
  return (
    <Frame summary={summary} height={height ?? Math.max(120, data.length * 40 + 24)} testId="breakdown-chart">
      {colors && (
        <ResponsiveContainer width="100%" height="100%">
          <BarChart accessibilityLayer={false} data={data} layout="vertical" margin={{ top: 4, right: 16, bottom: 4, left: 4 }}>
            <CartesianGrid stroke={colors.grid} horizontal={false} />
            <XAxis type="number" tickFormatter={compactMoney} tick={{ fill: colors.axis, fontSize: 11 }} tickLine={false} axisLine={false} />
            <YAxis type="category" dataKey="label" tick={{ fill: colors.text, fontSize: 12 }} tickLine={false} axisLine={false} width={96} />
            <Tooltip
              cursor={{ fill: colors.brandSoft }}
              content={({ active, payload }) => {
                const p = active && (payload?.[0]?.payload as ShareRow | undefined);
                return p ? <TooltipBox title={p.label} lines={[[valueLabel, formatMoney(p.value)], ["Share", `${Math.round((p.value / total) * 100)}%`]]} /> : null;
              }}
            />
            <Bar dataKey="value" fill={colors.brand} radius={[0, 4, 4, 0]} isAnimationActive={!reduced} maxBarSize={22} />
          </BarChart>
        </ResponsiveContainer>
      )}
    </Frame>
  );
}
