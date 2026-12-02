"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { navFor, sectionItems, sectionOf, SECTIONS, sectionHref, type NavItem } from "@/lib/nav";

/**
 * The pages of the current section as one row of tabs above the page (UI phase 1), with the section's name linking
 * back to its landing page. Not shown on the dashboard, on a section's own landing page, or in Settings (its pages
 * are reached from the Settings page).
 */
export function SectionTabs({ items }: { items: NavItem[] }) {
  const pathname = usePathname();
  const section = sectionOf(pathname, items);
  // A settings page leads back to the Settings page, where all of them are grouped (UI pass 9).
  if (section === "Setup") {
    return pathname === "/settings" ? null : (
      <nav aria-label="Settings" className="print:hidden mb-3">
        <Link href="/settings" className="inline-flex items-center gap-1 text-sm font-medium text-ink-600 hover:text-brand-700">← Settings</Link>
      </nav>
    );
  }
  if (!section || pathname.startsWith("/hub/")) return null;
  const meta = SECTIONS.find((s) => s.section === section)!;
  const pages = sectionItems(section, items);
  if (pages.length < 2) return null;
  const current = navFor(pathname, pages)?.href;
  return (
    <nav aria-label={`${meta.label} pages`} className="print:hidden -mx-4 mb-5 flex items-center gap-2 overflow-x-auto border-b border-ink-200 px-4 pb-px lg:-mx-6 lg:px-6">
      <Link href={sectionHref(meta)} className="shrink-0 py-2 pr-2 text-xs font-semibold uppercase tracking-eyebrow text-ink-500 hover:text-ink-900">{meta.label}</Link>
      {pages.map((p) => {
        const active = p.href === current;
        return (
          <Link key={p.href} href={p.href} aria-current={active ? "page" : undefined}
            className={`shrink-0 whitespace-nowrap border-b-2 px-2.5 py-2 text-sm transition-colors ${active ? "border-brand-500 font-semibold text-ink-900" : "border-transparent text-ink-600 hover:text-ink-900"}`}>
            {p.label}
          </Link>
        );
      })}
    </nav>
  );
}
