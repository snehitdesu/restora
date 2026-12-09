"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { SectionRail } from "@/components/layout/SectionRail";
import { SectionTabs } from "@/components/layout/SectionTabs";
import { NavProvider } from "@/lib/navContext";
import { BottomBar, DrawerSections } from "@/components/layout/MobileNav";
import { OutletSwitcher } from "@/components/layout/OutletSwitcher";
import { AccountMenu } from "@/components/layout/AccountMenu";
import { SearchPalette } from "@/components/layout/SearchPalette";
import { ConnectionPill, StatusFooter } from "@/components/layout/StatusFooter";
import { DesktopUpdateBanner } from "@/components/layout/DesktopUpdateBanner";
import { OfflineBillingBanner } from "@/components/layout/OfflineBillingBanner";
import { ThemeToggle } from "@/components/layout/ThemeToggle";
import { Icon } from "@/components/ui/Icon";
import { BrandMark, Wordmark, TAGLINE } from "@/components/layout/BrandMark";
import type { NavItem } from "@/lib/nav";
import type { ShellData } from "@/lib/auth/shell";
import { ShellProvider } from "@/lib/shellContext";
import { BackupHealthBanner } from "@/features/backoffice/backups";
import { TrainingBanner } from "@/components/layout/TrainingBanner";

/**
 * Back-office shell: sidebar (collapsible on tablet/mobile), top bar with outlet
 * + user. Provides the shell context (UI hints only) and remounts the page when
 * the outlet changes so no screen keeps another outlet's state.
 */
export function AppShell({ shell, nav, unread, children }: { shell: ShellData; nav: NavItem[]; unread: number | null; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  // Phone / tablet navigation drawer: Escape closes it and the page behind does not scroll while it is open.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = previous;
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);
  return (
    <div className="flex min-h-screen bg-ink-50">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded-md focus:bg-paper focus:px-3 focus:py-2 focus:shadow-pop">
        Skip to content
      </a>
      <aside
        id="app-navigation"
        aria-label="Navigation"
        {...(open ? { role: "dialog", "aria-modal": true } : {})}
        className={`print:hidden fixed inset-y-0 left-0 z-40 flex w-[min(17rem,85vw)] flex-col lg:w-24 border-r border-espresso-700 bg-espresso text-chrome transition-transform lg:sticky lg:top-0 lg:h-screen lg:translate-x-0 ${open ? "translate-x-0" : "-translate-x-full"}`}>
        <div className="flex h-16 shrink-0 items-center justify-between gap-2 border-b border-espresso-700 px-4 lg:justify-center lg:px-2">
          <Link href="/dashboard" onClick={() => setOpen(false)} className="flex items-center gap-2.5 rounded-md outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-400">
            <BrandMark className="h-8 w-8" decorative />
            <Wordmark tone="ivory" className="text-[1.15rem] lg:hidden" />
          </Link>
          <button type="button" className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-chrome-muted hover:bg-espresso-700 hover:text-chrome focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-400 lg:hidden" onClick={() => setOpen(false)} aria-label="Close navigation">
            <Icon name="x" />
          </button>
        </div>
        {/* Desktop: the section rail (UI phase 1). Phones and tablets: the full list in the drawer. */}
        <div className="hidden flex-1 overflow-y-auto px-2 py-3 lg:block">
          <SectionRail items={nav} />
        </div>
        <div className="flex-1 overflow-y-auto px-3 py-4 lg:hidden">
          <DrawerSections items={nav} onNavigate={() => setOpen(false)} />
        </div>
        <div className="shrink-0 border-t border-espresso-700 px-4 py-3 lg:hidden">
          <p className="font-display text-[12.5px] italic leading-snug text-chrome-muted">{TAGLINE}</p>
        </div>
      </aside>
      {open && <div className="fixed inset-0 z-30 bg-espresso/50 backdrop-blur-sm lg:hidden" onClick={() => setOpen(false)} aria-hidden />}

      <div className="flex min-w-0 flex-1 flex-col pb-16 sm:pb-0">
        <header className="print:hidden sticky top-0 z-20 flex h-16 items-center gap-3 border-b border-ink-300 bg-paper/90 px-4 backdrop-blur supports-[backdrop-filter]:bg-paper/80 lg:px-6">
          <button type="button" className="-ml-1.5 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-ink-600 hover:bg-ink-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 lg:hidden" onClick={() => setOpen(true)} aria-label="Open navigation" aria-expanded={open} aria-controls="app-navigation">
            <Icon name="menu" className="h-5 w-5" />
          </button>
          <div className="min-w-0 shrink">
            <OutletSwitcher outlets={shell.outlets} outletId={shell.outletId} />
          </div>
          <ConnectionPill desktop={shell.desktop} />
          <div className="ml-auto flex shrink-0 items-center gap-1 sm:gap-2.5">
            <SearchPalette pages={nav} />
            <ThemeToggle />
            {unread !== null && (
              <Link href="/notifications" className="relative inline-flex h-11 w-11 items-center justify-center rounded-lg text-ink-600 lg:h-9 lg:w-9 transition-colors hover:bg-ink-100 hover:text-ink-900" aria-label={`${unread} unread notifications`}>
                <Icon name="bell" className="h-5 w-5" />
                {unread > 0 && <span className="absolute right-1 top-1 min-w-4 rounded-full bg-bad-500 px-1 text-center text-[10px] font-semibold leading-4 text-white ring-2 ring-paper">{unread > 99 ? "99+" : unread}</span>}
              </Link>
            )}
            <div className="border-l border-ink-200 pl-1.5 sm:pl-2.5">
              <AccountMenu name={shell.user.name} roles={shell.roles} canHelp={shell.permissions.includes("outlet.manage")} />
            </div>
          </div>
        </header>
        <main id="main" className="min-w-0 flex-1 p-4 lg:p-6">
          <ShellProvider shell={shell}>
          <NavProvider items={nav}>
            <BackupHealthBanner shell={shell} />
            <TrainingBanner outlet={shell.outlets.find((o) => o.id === shell.outletId)} />
            <OfflineBillingBanner active={shell.offlineCounter} outletId={shell.outletId} />
            <DesktopUpdateBanner visible={shell.desktop && !shell.offlineCounter && shell.permissions.includes("outlet.manage")} />
            {shell.demo && (
              <p role="status" className="mb-4 rounded-lg border border-brand-200 bg-brand-50 px-3 py-2 text-sm font-medium text-ink-900">
                Demo restaurant: everyone trying RESTORA shares this sample café, and it is rebuilt every night. Nothing is sent out and no payment is real. Please do not type real guest details.
              </p>
            )}
            {shell.outletId ? (
              <div key={shell.outletId} className="animate-fade-in"><SectionTabs items={nav} />{children}</div>
            ) : (
              <div className="mx-auto mt-10 max-w-md rounded-xl border border-ink-200 bg-paper p-6 text-center shadow-pop">
                <span className="mx-auto mb-2 inline-flex h-11 w-11 items-center justify-center rounded-full bg-vanilla-100 text-vanilla-700"><Icon name="store" className="h-5 w-5" /></span>
                <p className="font-display text-lg font-semibold text-ink-800">No outlet assigned yet</p>
                <p className="mt-1 text-sm text-ink-500">You don&apos;t have access to any active outlet. Ask a manager to add you to an outlet.</p>
              </div>
            )}
          </NavProvider>
          </ShellProvider>
        </main>
        <BottomBar items={nav} onMenu={() => setOpen(true)} />
        <StatusFooter desktop={shell.desktop} cloudSync={shell.features.includes("cloudSync")} canSeeDevices={shell.permissions.includes("outlet.manage")} />
      </div>
    </div>
  );
}

