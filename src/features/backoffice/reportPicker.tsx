"use client";

/**
 * The report centre's list (UI phase 6): every report the user may run, grouped by what it is about, with a search
 * box and starred favourites (kept on this device) at the top. Replaces one long drop-down of ~50 titles.
 */
import { useEffect, useMemo, useState } from "react";
import type { ReportMeta } from "@/features/backoffice/reports";

const GROUPS: Array<{ name: string; ids: string[] }> = [
  { name: "Sales", ids: ["DAILY_SALES", "ITEM_SALES", "CATEGORY_SALES", "CUISINE_SALES", "SALES_TREND", "OUTLET_COMPARISON", "VARIANT_SALES", "MODIFIER_SALES", "ORDERS", "SALES_BY_STAFF", "MENU_ENGINEERING", "DISCOUNTS", "OUTSTANDING_ORDERS"] },
  { name: "GST and tax", ids: ["TAX_SUMMARY", "GSTR1_B2B", "GSTR1_B2C", "GSTR1_CREDIT_NOTES", "GSTR1_HSN", "INVOICES"] },
  { name: "Money", ids: ["PAYMENTS", "REFUNDS", "EXPENSES", "SALES_VS_PAYMENTS", "CASH_DRAWER", "PNL", "FINANCE_AUDIT"] },
  { name: "Stock and kitchen", ids: ["INVENTORY", "STOCK_MOVEMENT", "WASTAGE", "WASTAGE_TREND", "STOCK_COUNT_VARIANCE", "STOCK_ADJUSTMENTS", "MATERIAL_CONSUMPTION", "STOCK_AGEING", "CONSUMPTION_VARIANCE", "COUNT_VARIANCE_TREND", "STOCK_BY_DEPARTMENT", "DEPARTMENT_PNL", "DAILY_COSTING"] },
  { name: "Buying", ids: ["PURCHASES", "PURCHASE_TREND", "VENDOR_PURCHASING", "VENDOR_DUES", "VENDOR_AGING", "SUPPLIER_PRICES", "PURCHASE_PRICE_HISTORY", "VENDOR_SCORECARD"] },
  { name: "Guests and staff", ids: ["CUSTOMERS", "LOYALTY", "STAFF_HOURS"] },
];
const FAVOURITES_KEY = "restora.reports.favourites";

export function groupReports(reports: ReportMeta[]): Array<{ name: string; reports: ReportMeta[] }> {
  const known = new Set(GROUPS.flatMap((g) => g.ids));
  const out = GROUPS.map((g) => ({ name: g.name, reports: g.ids.map((id) => reports.find((r) => r.id === id)).filter((r): r is ReportMeta => Boolean(r)) }));
  out.push({ name: "Other", reports: reports.filter((r) => !known.has(r.id)) });
  return out.filter((g) => g.reports.length > 0);
}

export function ReportPicker({ reports, selectedId, onPick }: { reports: ReportMeta[]; selectedId: string | undefined; onPick: (id: string) => void }) {
  const [term, setTerm] = useState("");
  const [favs, setFavs] = useState<string[]>([]);
  useEffect(() => { try { setFavs(JSON.parse(localStorage.getItem(FAVOURITES_KEY) ?? "[]")); } catch { setFavs([]); } }, []);
  const toggle = (id: string) => setFavs((f) => {
    const next = f.includes(id) ? f.filter((x) => x !== id) : [...f, id];
    try { localStorage.setItem(FAVOURITES_KEY, JSON.stringify(next)); } catch { /* private mode: favourites last this visit */ }
    return next;
  });
  const t = term.trim().toLowerCase();
  const shown = t ? reports.filter((r) => r.title.toLowerCase().includes(t)) : reports;
  const groups = useMemo(() => {
    const g = groupReports(shown);
    const starred = shown.filter((r) => favs.includes(r.id));
    return starred.length ? [{ name: "Favourites", reports: starred }, ...g] : g;
  }, [shown, favs]);
  return (
    <nav aria-label="Reports" className="rounded-xl border border-ink-200 bg-paper p-2 shadow-card lg:sticky lg:top-20 lg:max-h-[calc(100vh-7rem)] lg:overflow-y-auto">
      <label className="block px-1 pb-2">
        <span className="sr-only">Search reports</span>
        <input type="search" value={term} onChange={(e) => setTerm(e.target.value)} placeholder="Search reports…"
          className="h-10 w-full rounded-md border border-ink-300 bg-paper px-3 text-sm text-ink-900 placeholder:text-ink-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500" />
      </label>
      {groups.length === 0 && <p className="px-2 py-3 text-sm text-ink-600">No report matches “{term}”.</p>}
      {groups.map((g) => (
        <div key={g.name} className="mb-2">
          <p className="px-2 pb-1 pt-2 text-xs font-semibold uppercase tracking-eyebrow text-ink-500">{g.name}</p>
          <ul>
            {g.reports.map((r) => {
              const active = r.id === selectedId;
              const fav = favs.includes(r.id);
              return (
                <li key={`${g.name}-${r.id}`} className="flex items-center gap-1">
                  <button type="button" onClick={() => onPick(r.id)} aria-current={active ? "true" : undefined}
                    className={`min-h-10 flex-1 rounded-md px-2 py-1.5 text-left text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 ${active ? "bg-brand-50 font-semibold text-brand-800" : "text-ink-800 hover:bg-ink-100"}`}>
                    {r.title}
                  </button>
                  <button type="button" onClick={() => toggle(r.id)} aria-pressed={fav} aria-label={fav ? `Remove ${r.title} from favourites` : `Add ${r.title} to favourites`}
                    className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md hover:bg-ink-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 ${fav ? "text-vanilla-600" : "text-ink-400"}`}>
                    <svg aria-hidden viewBox="0 0 24 24" className="h-4 w-4" fill={fav ? "currentColor" : "none"} stroke="currentColor" strokeWidth={2}><path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z" strokeLinejoin="round" /></svg>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}

/** What a report is for, in one line (UI pass 5). Reports without a line show none. */
export const REPORT_NOTES: Record<string, string> = {
  DAILY_SALES: "Each business day's bills: orders, covers, sales before and after discounts, tax and total.",
  ITEM_SALES: "How many of each dish sold and what it brought in, after its share of discounts.",
  CATEGORY_SALES: "Sales by menu category, to see which part of the menu earns.",
  SALES_TREND: "Sales by day, week or month, to spot growth or a slow patch.",
  VENDOR_SCORECARD: "How each vendor served this outlet: value received, deliveries on or before the expected date, damaged quantity, and price rises against the last price paid.",
  WASTAGE_TREND: "What wastage, spoilage and staff meals cost by day, week (Monday to Sunday) or month, with the item that cost the most each time.",
  ORDERS: "Every settled order with its amounts, for checking one bill.",
  DISCOUNTS: "Discounts given on paid orders, by reason and by who gave them.",
  TAX_SUMMARY: "Tax on invoices and credit notes, by rate: the starting point for the GST return.",
  GSTR1_B2B: "Invoices to GST-registered buyers, as the GSTR-1 B2B table needs them.",
  GSTR1_B2C: "Sales to consumers by place of supply and rate, for GSTR-1 B2C (small).",
  GSTR1_CREDIT_NOTES: "Credit notes for refunds, for the GSTR-1 credit and debit notes table.",
  GSTR1_HSN: "Sales by HSN / SAC code and rate, net of credit notes, for the GSTR-1 HSN summary.",
  INVOICES: "Every tax invoice issued, in number order: the invoice register.",
  PAYMENTS: "Every payment taken, by method, to match with the bank and the cash drawer.",
  REFUNDS: "Every refund, with its reason.",
  EXPENSES: "Outlet spending (gas, repairs, rent) recorded in Expenses.",
  PNL: "Profit and loss: sales less food cost and expenses.",
  INVENTORY: "What is in stock now and what it is worth.",
  WASTAGE: "What was thrown away, how much and what it cost.",
  STOCK_MOVEMENT: "Every stock movement: purchases, sales use, transfers, wastage and counts.",
  PURCHASES: "Goods received from vendors (posted GRNs) and their value.",
  VENDOR_DUES: "What is owed to each vendor.",
  CUSTOMERS: "Guests on record with their visits and spending (Owner only).",
  STAFF_HOURS: "Hours worked and overtime by staff member.",
};
