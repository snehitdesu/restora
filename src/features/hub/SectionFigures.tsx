"use client";

/**
 * Key figures at the top of a section's landing page (UI phase 5): what is waiting and what it adds up to, each linking
 * to the page that deals with it. Stock reads the stock screens' own endpoints; Buying, Money and Guests read
 * /api/analytics/section-summary. Nothing shows for a section without figures or a role without access.
 */
import Link from "next/link";
import { useQuery } from "@/lib/hooks/useApi";
import { useShell } from "@/lib/shellContext";
import { formatMoney } from "@/lib/format";
import type { PageCount, SummaryFigure } from "@/server/services/sectionSummary";

/** What waits on each page (UI pass 4), for the badges on a section's tiles; empty while loading or on error. */
export function usePageCounts(): Record<string, PageCount> {
  const { outletId } = useShell();
  const q = useQuery<Record<string, PageCount>>(outletId ? "/api/analytics/page-counts" : null, { outletId: outletId ?? undefined });
  return q.data ?? {};
}
import type { StockRow } from "@/features/backoffice/inventory";

function Figures({ figures, actions }: { figures: SummaryFigure[]; actions?: React.ReactNode }) {
  return (
    <div className="mb-6">
      <ul className="grid grid-cols-2 gap-3 lg:grid-cols-4" aria-label="Key figures">
        {figures.map((f) => (
          <li key={f.key}>
            <Link href={f.href} className="block h-full rounded-xl border border-ink-200 bg-paper p-4 shadow-card hover:border-brand-300 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500">
              <p className="text-xs font-semibold uppercase tracking-eyebrow text-ink-600">{f.label}</p>
              <p className={`mt-1 font-display text-2xl font-semibold tabular-nums ${f.tone === "warn" ? "text-warn-700" : "text-ink-900"}`}>{f.value}</p>
              {f.hint && <p className="text-xs text-ink-600">{f.hint}</p>}
            </Link>
          </li>
        ))}
      </ul>
      {actions && <div className="mt-3 flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

const action = "inline-flex h-10 items-center rounded-md border border-ink-300 bg-paper px-3 text-sm font-semibold text-ink-800 hover:bg-ink-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500";

function StockFigures({ outletId }: { outletId: string }) {
  const { can } = useShell();
  const stock = useQuery<StockRow[]>("/api/inventory/stock", { outletId });
  const low = useQuery<Array<{ materialId: string }>>("/api/inventory/low-stock", { outletId });
  if (!stock.data || !low.data) return null;
  const value = stock.data.reduce((a, r) => a + (r.value ?? 0), 0);
  const negative = stock.data.filter((r) => r.quantity < 0).length;
  const figures: SummaryFigure[] = [
    { key: "value", label: "Stock value", value: formatMoney(value), hint: "Quantity × average cost", href: "/inventory" },
    { key: "low", label: "At or below reorder level", value: String(low.data.length), href: "/procurement/reorder", tone: low.data.length ? "warn" : undefined },
    { key: "negative", label: "Negative balances", value: String(negative), hint: negative ? "Needs a stock count" : undefined, href: "/inventory", tone: negative ? "warn" : undefined },
  ];
  return (
    <Figures figures={figures} actions={<>
      {can("purchase.view") && low.data.length > 0 && <Link href="/procurement/reorder" className={action}>Raise purchase orders</Link>}
      {negative > 0 && <Link href="/inventory/counts" className={action}>Start a stock count</Link>}
      <Link href="/inventory/wastage" className={action}>Record wastage</Link>
    </>} />
  );
}

function ServerFigures({ outletId, section }: { outletId: string; section: "buying" | "money" | "guests" }) {
  const q = useQuery<SummaryFigure[]>("/api/analytics/section-summary", { outletId, section });
  if (!q.data || q.data.length === 0) return null;
  return <Figures figures={q.data} />;
}

export function SectionFigures({ slug }: { slug: string }) {
  const { outletId, can } = useShell();
  if (!outletId) return null;
  if (slug === "stock" && can("inventory.view")) return <StockFigures outletId={outletId} />;
  if (slug === "buying" && can("purchase.view")) return <ServerFigures outletId={outletId} section="buying" />;
  if (slug === "money" && can("finance.view")) return <ServerFigures outletId={outletId} section="money" />;
  if (slug === "guests" && can("customer.view")) return <ServerFigures outletId={outletId} section="guests" />;
  return null;
}
