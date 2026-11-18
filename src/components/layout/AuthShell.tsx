import type { ReactNode } from "react";
import { BrandMark, Wordmark, TAGLINE } from "@/components/layout/BrandMark";
import { AuthIllustration } from "@/components/layout/AuthIllustration";
import { Icon, type IconName } from "@/components/ui/Icon";

/** Shared control styles for the authentication forms (48 px tall, 16 px text so phones never zoom, terracotta focus ring). */
export const authInput =
  "mt-1.5 block h-12 w-full rounded-xl border border-ink-200 bg-ink-100 px-4 text-base text-ink-900 placeholder:text-ink-500 focus:bg-paper transition-[border-color,box-shadow] duration-150 hover:border-ink-400 focus:border-brand-500 focus:outline-none focus:ring-4 focus:ring-brand-500/15 focus-visible:outline-none aria-[invalid=true]:border-bad-500 aria-[invalid=true]:focus:ring-bad-500/15";
export const authLabel = "block text-sm font-medium text-ink-700";

const HIGHLIGHTS: Array<{ icon: IconName; text: string }> = [
  { icon: "pos", text: "Billing & POS" },
  { icon: "kitchen", text: "Kitchen tickets" },
  { icon: "box", text: "Stock & recipes" },
];

function Brand() {
  return (
    <div aria-label="RESTORA" role="img" className="flex items-center gap-2.5">
      <BrandMark className="h-9 w-9" decorative />
      <span className="leading-none">
        <Wordmark className="block text-[1.15rem]" />
        <span className="mt-1 block text-xs font-medium text-ink-500">{TAGLINE}</span>
      </span>
    </div>
  );
}

/**
 * Sign-in and password pages (/login, /forgot-password, /set-password, /account/password).
 *
 * Desktop (≥ 1024 px): a split screen like the leading restaurant POS products. Left, a warm welcome panel with
 * RESTORA's own illustration and what the product does; right, one white card with the form. Phones and tablets: the
 * brand on top and the same card full width, the illustration left out so the form is the first thing on screen.
 * Short windows (the 1024×700 desktop minimum) tighten the vertical rhythm so an error never forces scrolling.
 */
export function AuthShell({ title, subtitle, children, footer, help }: { title: string; subtitle?: ReactNode; children: ReactNode; footer?: ReactNode; help?: ReactNode }) {
  return (
    <div className="relative flex min-h-screen flex-col bg-gradient-to-br from-paper via-paper to-brand-50 lg:grid lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
      {/* thin terracotta rule across the top */}
      <div aria-hidden className="fixed inset-x-0 top-0 z-10 h-[3px] bg-brand-500" />

      {/* The one brand mark: in the page flow on phones and tablets, pinned over the welcome panel's corner on desktop. */}
      <header className="px-5 pt-7 sm:px-8 lg:absolute lg:left-0 lg:top-0 lg:z-10 lg:px-12 lg:pt-10 xl:px-16">
        <Brand />
      </header>

      <aside className="relative hidden flex-col overflow-hidden px-12 pb-10 pt-28 lg:flex xl:px-16 [@media(max-height:760px)]:pt-24">
        <div className="flex flex-1 flex-col items-center justify-center text-center">
          <AuthIllustration className="w-full max-w-[480px] [@media(max-height:760px)]:max-w-[380px]" />
          <p className="mt-6 font-display text-[2.75rem] font-bold leading-none tracking-[-0.02em] text-ink-900 [@media(max-height:760px)]:mt-3 [@media(max-height:760px)]:text-4xl">
            Welcome!
          </p>
          <p className="mt-3 max-w-md text-[17px] leading-relaxed text-ink-600 [@media(max-height:760px)]:mt-2">
            Orders, kitchen tickets, billing and stock: one screen for your whole restaurant.
          </p>
          <ul className="mt-6 flex flex-wrap justify-center gap-2.5 [@media(max-height:760px)]:mt-4">
            {HIGHLIGHTS.map((h) => (
              <li key={h.text} className="flex items-center gap-2 rounded-full border border-ink-200 bg-white/70 px-3.5 py-1.5 text-sm font-medium text-ink-700">
                <Icon name={h.icon} className="h-4 w-4 text-brand-600" />
                {h.text}
              </li>
            ))}
          </ul>
        </div>
      </aside>

      <div className="flex flex-1 flex-col lg:min-h-screen">
        <main className="flex flex-1 items-start justify-center px-4 py-8 sm:items-center sm:px-8 lg:py-10 [@media(max-height:760px)]:py-5">
          <div className="w-full max-w-[440px]">
            <div className="rounded-2xl border border-ink-200 bg-paper px-6 py-8 shadow-[0_2px_6px_rgba(28,22,18,0.05),0_24px_48px_-24px_rgba(28,22,18,0.22)] sm:px-10 sm:py-10 [@media(max-height:760px)]:py-7">
              <h1 className="text-[1.75rem] font-semibold leading-tight tracking-[-0.02em] text-ink-900 sm:text-[2rem]">{title}</h1>
              {subtitle && <p className="mt-1.5 text-base leading-relaxed text-ink-500">{subtitle}</p>}
              <div className="mt-7 [@media(max-height:760px)]:mt-5">{children}</div>
            </div>
            {footer}
            <p className="mt-5 flex items-center justify-center gap-1.5 text-xs text-ink-500 [@media(max-height:760px)]:mt-3">
              <Icon name="shield" className="h-3.5 w-3.5 text-ink-400" />
              Secure restaurant workspace
            </p>
          </div>
        </main>
        <footer className="min-h-9 shrink-0 px-6 pb-6 text-center text-sm text-ink-500 [@media(max-height:760px)]:pb-3">{help}</footer>
      </div>
    </div>
  );
}
