"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Icon } from "@/components/ui/Icon";
import { railSections, sectionHref, sectionOf, type NavItem } from "@/lib/nav";

/**
 * Phones and tablets (UI pass 2): the drawer lists Home and the sections (each opens its page of tiles), like the
 * desktop rail but with a line on what each holds, instead of every page in one long list.
 */
export function DrawerSections({ items, onNavigate }: { items: NavItem[]; onNavigate: () => void }) {
  const pathname = usePathname();
  const current = sectionOf(pathname, items);
  const row = (href: string, label: string, icon: Parameters<typeof Icon>[0]["name"], hint: string, active: boolean) => (
    <Link key={href} href={href} onClick={onNavigate} aria-current={active ? "page" : undefined}
      className={`flex min-h-12 items-center gap-3 rounded-lg px-3 py-2 ${active ? "bg-espresso-700 text-chrome" : "text-chrome-muted hover:bg-espresso-800 hover:text-chrome"}`}>
      <Icon name={icon} className={`h-5 w-5 shrink-0 ${active ? "text-brand-400" : ""}`} />
      <span className="min-w-0"><span className="block text-sm font-semibold">{label}</span><span className="block truncate text-xs text-chrome-muted">{hint}</span></span>
    </Link>
  );
  return (
    <nav aria-label="Sections" className="flex flex-col gap-1">
      {row("/dashboard", "Home", "home", "Today at this outlet", pathname === "/dashboard")}
      {railSections(items).map((s) => row(sectionHref(s), s.label, s.icon, s.description, current === s.section))}
    </nav>
  );
}

/**
 * The phone's bottom bar (UI pass 2): Home, Service, Insights when the user has them, and Menu (opens the drawer).
 * Hidden from tablets up, where the rail or the header's menu button is in reach.
 */
export function BottomBar({ items, onMenu }: { items: NavItem[]; onMenu: () => void }) {
  const pathname = usePathname();
  const current = sectionOf(pathname, items);
  const sections = railSections(items);
  const has = (slug: string) => sections.find((s) => s.slug === slug);
  const tab = (href: string, label: string, icon: Parameters<typeof Icon>[0]["name"], active: boolean) => (
    <Link key={href} href={href} aria-current={active ? "page" : undefined}
      className={`flex flex-1 flex-col items-center justify-center gap-0.5 py-1.5 text-[11px] font-medium ${active ? "text-brand-700" : "text-ink-600"}`}>
      <Icon name={icon} className="h-5 w-5" />{label}
    </Link>
  );
  const service = has("service");
  const insights = has("insights");
  return (
    <nav aria-label="Quick" className="print:hidden fixed inset-x-0 bottom-0 z-30 flex h-16 border-t border-ink-200 bg-paper/95 pb-[env(safe-area-inset-bottom)] backdrop-blur sm:hidden">
      {tab("/dashboard", "Home", "home", pathname === "/dashboard")}
      {service && tab(sectionHref(service), "Service", "pos", current === service.section)}
      {insights && tab(sectionHref(insights), "Insights", "chart", current === insights.section)}
      <button type="button" onClick={onMenu} aria-controls="app-navigation" className="flex flex-1 flex-col items-center justify-center gap-0.5 py-1.5 text-[11px] font-medium text-ink-600">
        <Icon name="menu" className="h-5 w-5" />Menu
      </button>
    </nav>
  );
}
