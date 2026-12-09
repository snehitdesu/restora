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
 * Sections long enough to need grouping by task (UX plan §1.1, roadmap UX): each group lists its pages in order; a page
 * of the section that no group names is shown under "More", so a new page is never hidden.
 */
export const TASK_GROUPS: Record<string, Array<{ title: string; hrefs: string[] }>> = {
  stock: [
    { title: "Count and check", hrefs: ["/inventory", "/inventory/counts", "/inventory/variance"] },
    { title: "Move and make", hrefs: ["/inventory/transfers", "/inventory/issues", "/inventory/production", "/inventory/worksheet"] },
    { title: "Waste and expiry", hrefs: ["/inventory/wastage", "/inventory/expiry"] },
    { title: "Set up", hrefs: ["/master/materials", "/master/units", "/inventory/labels", "/inventory/matrix", "/inventory/ledger"] },
  ],
  buying: [
    { title: "What to buy", hrefs: ["/procurement/reorder", "/inventory/forecast", "/procurement/queue"] },
    { title: "Order", hrefs: ["/procurement/rfqs", "/procurement/indents", "/procurement/purchase-orders"] },
    { title: "Receive and pay", hrefs: ["/procurement/grns", "/procurement/bills", "/procurement/payments"] },
    { title: "Suppliers", hrefs: ["/master/vendors", "/procurement/prices"] },
  ],
};

/** The three everyday stock jobs, first on the Stock page as big buttons (UX plan §6). */
export const EVERYDAY_JOBS: Record<string, Array<{ href: string; label: string }>> = {
  stock: [
    { href: "/procurement/grns", label: "Receive a delivery" },
    { href: "/inventory/counts", label: "Count stock" },
    { href: "/inventory/wastage", label: "Record wastage" },
  ],
};

/** The section's pages in task groups (pages no group names go under "More"); null when the section is not grouped. */
export function groupPages(slug: string, pages: NavItem[]): Array<{ title: string; pages: NavItem[] }> | null {
  const groups = TASK_GROUPS[slug];
  if (!groups) return null;
  const byHref = new Map(pages.map((p) => [p.href, p]));
  const named = new Set(groups.flatMap((g) => g.hrefs));
  const out = groups.map((g) => ({ title: g.title, pages: g.hrefs.map((h) => byHref.get(h)).filter((p): p is NavItem => Boolean(p)) }));
  const rest = pages.filter((p) => !named.has(p.href));
  if (rest.length) out.push({ title: "More", pages: rest });
  return out.filter((g) => g.pages.length > 0);
}

/**
 * A section's landing page (UI phase 1): every page of the section the user can open, as tiles with what each is for.
 * Phone-friendly: one column, then two, then three. Stock and Buying are grouped by task, Stock with its three
 * everyday jobs first.
 */
export function SectionHub({ slug }: { slug: string }) {
  const items = useNavItems();
  const counts = usePageCounts();
  const meta = sectionBySlug(slug);
  if (!meta || meta.section === "Setup") notFound();
  const pages = sectionItems(meta.section, items);
  const counter: NavItem[] = meta.slug === "service" ? COUNTER_TASKS.map((h) => items.find((i) => i.href === h)).filter((i): i is NavItem => Boolean(i)) : [];
  const groups = groupPages(meta.slug, pages);
  // Only the jobs this person can open (the receiving page lives under Buying).
  const jobs = (EVERYDAY_JOBS[meta.slug] ?? []).filter((j) => items.some((i) => i.href === j.href));
  return (
    <>
      <PageHeader title={meta.label} subtitle={meta.description} />
      <SectionFigures slug={meta.slug} />
      {jobs.length > 0 && (
        <nav aria-label="Everyday jobs" className="mb-4 grid gap-3 sm:grid-cols-3">
          {jobs.map((j) => (
            <Link key={j.href} href={j.href} className="inline-flex min-h-14 items-center justify-center rounded-xl bg-action-brand px-4 text-base font-bold text-white shadow-card outline-none hover:bg-action-brand-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500">
              {j.label}
            </Link>
          ))}
        </nav>
      )}
      {pages.length === 0 ? (
        <p className="text-sm text-ink-600">Your role has no pages in this section at this outlet.</p>
      ) : groups ? (
        groups.map((g) => (
          <section key={g.title} aria-label={g.title} className="mb-5">
            <h2 className="mb-2 text-xs font-semibold uppercase tracking-eyebrow text-ink-500">{g.title}</h2>
            <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3" aria-label={`${g.title} pages`}>
              {g.pages.map((p) => <Tile key={p.href} p={p} count={counts[p.href]} />)}
            </ul>
          </section>
        ))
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
