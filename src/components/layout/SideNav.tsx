"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { Icon } from "@/components/ui/Icon";
import { groupNav, sideNavCurrent, sideNavParts, type NavItem } from "@/lib/nav";

/**
 * Grouped, permission-filtered navigation; the most specific matching entry is current. Settings pages are reached
 * through "Settings" (they highlight it), and rarely used tools fold under "More tools" (UX fix list 2026-11-25).
 */
export function SideNav({ items, onNavigate }: { items: NavItem[]; onNavigate?: () => void }) {
  const pathname = usePathname();
  const current = sideNavCurrent(pathname, items);
  const { main, more } = sideNavParts(items);
  const inMore = more.some((i) => i.href === current);
  const [moreOpen, setMoreOpen] = useState(false);
  useEffect(() => { if (inMore) setMoreOpen(true); }, [inMore]);
  const link = (item: NavItem) => {
    const active = item.href === current;
    return (
      <Link
        key={item.href}
        href={item.href}
        onClick={onNavigate}
        aria-current={active ? "page" : undefined}
        title={item.description}
        className={`group relative flex min-h-11 items-center gap-2.5 rounded-md px-3 py-2 text-sm font-medium outline-none lg:min-h-0 lg:text-[0.8125rem] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand-400 ${
          active ? "bg-espresso-700 text-chrome" : "text-chrome-muted hover:bg-espresso-800 hover:text-chrome"
        }`}
      >
        {active && <span aria-hidden className="absolute inset-y-1.5 left-0 w-1 rounded-r-full bg-brand-500" />}
        <Icon name={item.icon} className={`h-[1.05rem] w-[1.05rem] shrink-0 ${active ? "text-brand-400" : "text-chrome-muted group-hover:text-chrome"}`} />
        <span className="truncate">{item.label}</span>
      </Link>
    );
  };
  return (
    <nav aria-label="Main" className="flex flex-col gap-4">
      {groupNav(main).map((g) => (
        <div key={g.section ?? "_"} className="flex flex-col gap-0.5">
          {g.section && <p className="px-3 pb-1 pt-0.5 text-[10.5px] font-semibold uppercase tracking-eyebrow text-chrome-muted">{g.section}</p>}
          {g.items.map(link)}
        </div>
      ))}
      {more.length > 0 && (
        <div className="flex flex-col gap-0.5">
          <button type="button" aria-expanded={moreOpen} onClick={() => setMoreOpen((o) => !o)}
            className="flex min-h-11 items-center justify-between rounded-md px-3 py-2 text-left text-[10.5px] font-semibold uppercase tracking-eyebrow text-chrome-muted hover:text-chrome lg:min-h-0 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-400">
            More tools ({more.length})
            <span aria-hidden>{moreOpen ? "−" : "+"}</span>
          </button>
          {moreOpen && more.map(link)}
        </div>
      )}
    </nav>
  );
}
