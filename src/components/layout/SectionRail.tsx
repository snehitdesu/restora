"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Icon } from "@/components/ui/Icon";
import { railSections, sectionHref, sectionOf, type NavItem } from "@/lib/nav";

/**
 * The desktop icon rail (UI phase 1): Home and one entry per section the user can use, each with its icon and a short
 * name under it. The section of the current page is marked. Phones and tablets keep the full list in the drawer.
 */
export function SectionRail({ items }: { items: NavItem[] }) {
  const pathname = usePathname();
  const current = sectionOf(pathname, items);
  const home = pathname === "/dashboard";
  const entry = (href: string, label: string, icon: Parameters<typeof Icon>[0]["name"], active: boolean, title: string) => (
    <Link key={href} href={href} aria-current={active ? "page" : undefined} title={title}
      className={`group relative flex flex-col items-center gap-1 rounded-lg px-1 py-2 text-[11px] font-medium leading-tight outline-none transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-400 ${
        active ? "bg-espresso-700 text-chrome" : "text-chrome-muted hover:bg-espresso-800 hover:text-chrome"
      }`}>
      {active && <span aria-hidden className="absolute inset-y-2 left-0 w-1 rounded-r-full bg-brand-500" />}
      <Icon name={icon} className={`h-5 w-5 ${active ? "text-brand-400" : "text-chrome-muted group-hover:text-chrome"}`} />
      <span className="text-center">{label}</span>
    </Link>
  );
  return (
    <nav aria-label="Sections" className="flex flex-col gap-1">
      {entry("/dashboard", "Home", "home", home, "Today at this outlet")}
      {railSections(items).map((s) => entry(sectionHref(s), s.label, s.icon, current === s.section, s.description))}
    </nav>
  );
}
