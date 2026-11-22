"use client";

import Link from "next/link";
import { useEffect, useId, useState, type ReactNode } from "react";
import { Icon } from "@/components/ui/Icon";

const TONE = {
  warn: { strip: "border-warn-500 bg-warn-50", icon: "text-warn-700", title: "text-ink-900" },
  bad: { strip: "border-bad-500 bg-bad-50", icon: "text-bad-700", title: "text-ink-900" },
  info: { strip: "border-info-500 bg-info-50", icon: "text-info-700", title: "text-ink-900" },
} as const;

const KEY = (id: string) => `restora-dismissed:${id}`;

/**
 * Compact, dismissible alert strip (dashboard). One line: icon, title, action link, Details, dismiss.
 * Dismissing hides it for this browser session only (sessionStorage): the underlying problem is not fixed by
 * hiding the message, so it comes back at the next sign-in until it is actually resolved.
 */
export function AlertStrip({ id, title, action, children, tone = "warn" }: { id: string; title: string; action?: { href: string; label: string }; children?: ReactNode; tone?: keyof typeof TONE }) {
  const [hidden, setHidden] = useState(false);
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  useEffect(() => {
    try {
      if (sessionStorage.getItem(KEY(id)) === "1") setHidden(true);
    } catch {
      /* storage blocked: always show */
    }
  }, [id]);
  if (hidden) return null;
  const t = TONE[tone];
  const dismiss = () => {
    setHidden(true);
    try {
      sessionStorage.setItem(KEY(id), "1");
    } catch {
      /* storage blocked: hidden until reload */
    }
  };
  return (
    <section role="status" aria-label={title} data-alert={id} className={`rounded-xl border-l-4 px-3 py-2 text-sm shadow-card ${t.strip}`}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Icon name="alert" className={`h-4 w-4 shrink-0 ${t.icon}`} />
        {/* basis-48: on a phone the actions wrap under the title instead of squeezing it into a narrow column. */}
        <p className={`min-w-0 flex-1 basis-48 font-semibold ${t.title}`}>{title}</p>
        <div className="flex shrink-0 items-center gap-1">
          {children && (
            <button type="button" aria-expanded={open} aria-controls={detailsId} onClick={() => setOpen((o) => !o)} className="inline-flex min-h-9 items-center rounded-md px-2 text-xs font-semibold text-ink-700 hover:bg-paper/70">
              {open ? "Hide details" : "Details"}
            </button>
          )}
          {action && (
            <Link href={action.href} className="inline-flex min-h-9 items-center rounded-md px-2 text-xs font-semibold text-brand-700 underline-offset-2 hover:underline">
              {action.label}
            </Link>
          )}
          <button type="button" onClick={dismiss} aria-label={`Dismiss: ${title}`} title="Hide until next sign-in" className="inline-flex h-9 w-9 items-center justify-center rounded-md text-ink-600 hover:bg-paper/70 hover:text-ink-900">
            <Icon name="x" className="h-4 w-4" />
          </button>
        </div>
      </div>
      {children && (
        <div id={detailsId} hidden={!open} className="mt-1.5 pl-7 text-ink-700">
          {children}
        </div>
      )}
    </section>
  );
}
