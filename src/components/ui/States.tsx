"use client";

import { ApiError, describeError } from "@/lib/api/client";
import { Button } from "@/components/ui/Button";
import { Icon, type IconName } from "@/components/ui/Icon";

export function Spinner({ label = "Loading" }: { label?: string }) {
  return (
    <span role="status" className="inline-flex items-center gap-2 text-sm text-ink-500">
      <span aria-hidden className="h-4 w-4 animate-spin rounded-full border-2 border-ink-300 border-t-brand-500" />
      {label}
    </span>
  );
}

/** Loading placeholder block. Compose several to sketch a page while it loads. */
export function Skeleton({ className = "h-4 w-full" }: { className?: string }) {
  return <span aria-hidden className={`skeleton block rounded-md ${className}`} />;
}

/**
 * A page or panel loading: grey placeholder lines in the shape of a heading and a few rows (UX fix list 2026-11-25),
 * so the screen does not jump when the content arrives. The label is read out to screen readers.
 */
export function LoadingState({ label = "Loading…" }: { label?: string }) {
  return (
    <div role="status" aria-live="polite" className="flex h-full min-h-32 w-full flex-col gap-3 p-6">
      <span className="sr-only">{label}</span>
      <Skeleton className="h-6 w-1/3" />
      <Skeleton className="h-4 w-2/3" />
      <div className="mt-2 grid gap-2">
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-5/6" />
      </div>
    </div>
  );
}

/** An empty list or page: a picture, what it is, what it is for and the first step (UI phase 1: always an icon, readable text). */
export function EmptyState({ title, hint, action, icon = "inbox" }: { title: string; hint?: string; action?: React.ReactNode; icon?: IconName }) {
  return (
    <div className="flex h-full min-h-40 flex-col items-center justify-center gap-2 p-8 text-center">
      <span className="mb-1 inline-flex h-14 w-14 items-center justify-center rounded-2xl border border-dashed border-ink-300 bg-paper-warm text-brand-600">
        <Icon name={icon} className="h-6 w-6" />
      </span>
      <p className="font-display text-lg font-semibold text-ink-900">{title}</p>
      {hint && <p className="max-w-md text-[0.9375rem] leading-relaxed text-ink-700">{hint}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

/** What a 404 says, whatever the server's message: the same text for a made-up id and another restaurant's (B-17). */
export const NOT_FOUND_MESSAGE = "This record doesn't exist, or it isn't available to you here. Check the link, or open it from its list.";

/** Error state that distinguishes session expiry, missing permission, a missing record and network failure. */
export function ErrorState({ error, onRetry, compact = false }: { error: unknown; onRetry?: () => void; compact?: boolean }) {
  const kind = error instanceof ApiError ? error.kind : "unknown";
  const title =
    kind === "unauthorized" ? "Session ended" : kind === "forbidden" ? "Not allowed" : kind === "not_found" ? "Not found" : kind === "network" ? "Can't reach the server" : "Something went wrong";
  return (
    <div role="alert" className={`flex flex-col items-center justify-center gap-2 text-center ${compact ? "p-3" : "min-h-32 p-6"}`}>
      <Icon name="alert" className="h-5 w-5 text-bad-500" />
      <p className="text-sm font-medium text-ink-900">{title}</p>
      <p className="max-w-md text-sm text-ink-500">{kind === "not_found" ? NOT_FOUND_MESSAGE : describeError(error)}</p>
      <div className="mt-1 flex gap-2">
        {kind === "not_found" ? (
          <a href="/dashboard" className="text-sm font-medium text-brand-600 underline">Back to dashboard</a>
        ) : kind === "unauthorized" ? (
          <a href={`/login?next=${typeof window !== "undefined" ? encodeURIComponent(window.location.pathname) : "/"}`} className="text-sm font-medium text-brand-600 underline">
            Sign in again
          </a>
        ) : (
          onRetry && kind !== "forbidden" && (
            <Button size="sm" onClick={onRetry}>
              <Icon name="refresh" /> Retry
            </Button>
          )
        )}
      </div>
    </div>
  );
}

/**
 * A detail screen's record does not exist or is not this restaurant's (B-17): exactly the 404 ErrorState, so every
 * screen says the same thing whether it learnt it from the API or from a list it already had.
 */
export function NotFoundState() {
  return <ErrorState error={new ApiError(404, "NotFoundError", "")} />;
}

/** Full-page gate when the user lacks the permission for a whole surface. */
export function ForbiddenPage({ title, reason }: { title: string; reason: string }) {
  return (
    <main className="flex min-h-[60vh] items-center justify-center p-6">
      <div role="alert" className="max-w-md rounded-xl border border-ink-200 bg-paper p-6 text-center shadow-pop">
        <h1 className="text-[1.3rem] font-semibold">{title}</h1>
        <p className="mt-2 text-sm text-ink-500">{reason}</p>
        {/* Not a dead end (UX fix list 2026-11-25): who can change it, and a way on. */}
        <p className="mt-2 text-sm text-ink-600">If you need this, ask the Owner: they can allow it for your role in Settings › Roles &amp; permissions.</p>
        <div className="mt-4 flex flex-wrap justify-center gap-3">
          <a href="/dashboard" className="inline-flex min-h-11 items-center text-sm font-medium text-brand-600 underline">Back to dashboard</a>
          <a href="/pos" className="inline-flex min-h-11 items-center text-sm font-medium text-brand-600 underline">Go to the POS</a>
        </div>
      </div>
    </main>
  );
}
