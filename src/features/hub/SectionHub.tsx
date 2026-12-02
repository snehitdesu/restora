"use client";

import Link from "next/link";
import { notFound } from "next/navigation";
import { Icon } from "@/components/ui/Icon";
import { PageHeader } from "@/components/ui/Page";
import { SectionFigures, usePageCounts } from "@/features/hub/SectionFigures";
import type { PageCount } from "@/server/services/sectionSummary";
import { useNavItems } from "@/lib/navContext";
import { sectionBySlug, sectionItems, type NavItem } from "@/lib/nav";

/**
 * The counter's other jobs, gathered on the Service page (UI phase 4, the reference POS's "Operations" screen): what a
 * cashier or manager does besides billing, wherever it lives in the menu. Only the ones the user can open are shown.
 */
const COUNTER_TASKS = ["/finance/drawer", "/finance/petty-cash", "/finance/expenses", "/finance/money-desk", "/reports/day-summary", "/customers", "/settings/printers", "/staff/checklists", "/notifications"];

/**
 * A section's landing page (UI phase 1): every page of the section the user can open, as tiles with what each is for.
 * Phone-friendly: one column, then two, then three.
 */
export function SectionHub({ slug }: { slug: string }) {
  const items = useNavItems();
  const counts = usePageCounts();
  const meta = sectionBySlug(slug);
  if (!meta || meta.section === "Setup") notFound();
  const pages = sectionItems(meta.section, items);
  const counter: NavItem[] = meta.slug === "service" ? COUNTER_TASKS.map((h) => items.find((i) => i.href === h)).filter((i): i is NavItem => Boolean(i)) : [];
  return (
    <>
      <PageHeader title={meta.label} subtitle={meta.description} />
      <SectionFigures slug={meta.slug} />
      {pages.length === 0 ? (
        <p className="text-sm text-ink-600">Your role has no pages in this section at this outlet.</p>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3" aria-label={`${meta.label} pages`}>
          {pages.map((p) => <Tile key={p.href} p={p} count={counts[p.href]} />)}
        </ul>
      )}
      {counter.length > 0 && (
        <>
          <h2 className="mb-2 mt-6 text-xs font-semibold uppercase tracking-eyebrow text-ink-500">At the counter</h2>
          <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3" aria-label="Counter tasks">
            {counter.map((p) => <Tile key={p.href} p={p} count={counts[p.href]} />)}
          </ul>
        </>
      )}
    </>
  );
}

function Tile({ p, count }: { p: NavItem; count?: PageCount }) {
  return (
    <li>
              <Link href={p.href}
                className="group flex h-full items-start gap-3 rounded-xl border border-ink-200 bg-paper p-4 shadow-card outline-none transition-colors hover:border-brand-300 hover:bg-ink-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500">
                <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-brand-50 text-brand-700"><Icon name={p.icon} className="h-5 w-5" /></span>
                <span className="min-w-0">
                  <span className="flex flex-wrap items-center gap-2 font-semibold text-ink-900">{p.label}{count && <span className={`rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums ${count.tone === "warn" ? "bg-warn-100 text-warn-800" : "bg-ink-100 text-ink-700"}`}>{count.count} {count.label}</span>}</span>
                  <span className="mt-0.5 block text-sm text-ink-600">{p.description}</span>
                </span>
              </Link>
            </li>
  );
}
