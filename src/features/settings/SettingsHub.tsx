"use client";

/**
 * Settings (UX fix list 2026-11-25): every settings page in one place, grouped by what it is about, instead of 14 links
 * in the side menu. Each card links to the page at its own address; only pages this login may open are shown (the same
 * rule as the menu, lib/nav.ts navAllowed), and each page still checks its own permission.
 */
import Link from "next/link";
import { useShell } from "@/lib/shellContext";
import { NAV_ITEMS, SETTINGS_GROUPS, type NavItem } from "@/lib/nav";
import { Icon } from "@/components/ui/Icon";
import { PageHeader } from "@/components/ui/Page";

const GROUP_PURPOSE: Record<(typeof SETTINGS_GROUPS)[number], string> = {
  Restaurant: "Your restaurant's details, branches, opening calendar and targets",
  "Devices & printing": "Printers, bills and receipts, counter tills and the desktop link",
  "People & access": "What each staff role can do",
  "Buying & money rules": "Who approves purchases",
  Connections: "Payments, delivery platforms, WhatsApp / SMS / e-mail and accounting",
  "Data & safety": "Backups and the record of who changed what",
};

export function SettingsHub() {
  const { can, feature } = useShell();
  const allowed = (i: NavItem) =>
    Boolean(i.hub) && !i.planned && (!i.feature || feature(i.feature)) && (!i.permission || can(i.permission)) && (!i.anyOf || i.anyOf.some((p) => can(p)));
  const groups = SETTINGS_GROUPS.map((g) => ({ group: g, items: NAV_ITEMS.filter((i) => allowed(i) && i.hub?.group === g) })).filter((g) => g.items.length);
  return (
    <>
      <PageHeader title="Settings" subtitle="Everything about how RESTORA is set up for your restaurant" />
      {groups.length === 0 ? (
        <p className="text-sm text-ink-600">Your role has no settings to change. The Owner can allow it in Settings › Roles &amp; permissions.</p>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {groups.map((g) => (
            <section key={g.group} aria-labelledby={`set-${g.group}`} className="rounded-xl border border-ink-200 bg-paper p-4">
              <h2 id={`set-${g.group}`} className="text-base font-semibold text-ink-900">{g.group}</h2>
              <p className="mb-3 text-sm text-ink-600">{GROUP_PURPOSE[g.group]}</p>
              <ul className="space-y-1">
                {g.items.map((i) => (
                  <li key={i.href}>
                    <Link href={i.href} className="flex min-h-11 items-start gap-3 rounded-md px-2 py-2 hover:bg-ink-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500">
                      <Icon name={i.icon} className="mt-0.5 h-4 w-4 shrink-0 text-brand-600" />
                      <span className="min-w-0">
                        <span className="block text-sm font-medium text-ink-900">{i.label}</span>
                        <span className="block text-xs text-ink-600">{i.description}</span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </>
  );
}
