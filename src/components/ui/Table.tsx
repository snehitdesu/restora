"use client";

import { emptyHintFor } from "@/components/ui/emptyHints";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { EmptyState, ErrorState, Spinner, Skeleton } from "@/components/ui/States";
import { ScrollRegion } from "@/components/ui/ScrollRegion";

export type Column<T> = {
  key: string;
  header: ReactNode;
  cell: (row: T) => ReactNode;
  /** Numbers / money: right-aligned, tabular figures. */
  numeric?: boolean;
  className?: string;
};

/**
 * Dense data table with built-in loading / error / empty states. Rows are
 * clickable (and keyboard-activatable with Enter) when `onRowClick` is given.
 * Data already on screen stays visible while a reload runs.
 */
export function DataTable<T>({
  columns,
  rows,
  rowKey,
  loading = false,
  error,
  onRetry,
  empty = "Nothing here yet",
  emptyHint,
  onRowClick,
  label,
  footer,
}: {
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  loading?: boolean;
  error?: unknown;
  onRetry?: () => void;
  empty?: string;
  emptyHint?: ReactNode;
  onRowClick?: (row: T) => void;
  /** Accessible name of the table. */
  label: string;
  footer?: ReactNode;
}) {
  if (error) return <div className="rounded-xl border border-ink-200/70 bg-paper shadow-card"><ErrorState error={error} onRetry={onRetry} /></div>;
  return (
    <ScrollRegion label={`${label} (scrolls sideways)`} className="relative rounded-xl border border-ink-200/70 bg-paper shadow-card">
      <table className="w-full min-w-max border-collapse text-sm" aria-label={label} aria-busy={loading || undefined}>
        <thead>
          <tr className="sticky top-0 z-10 border-b border-ink-200 bg-ink-50 text-left text-[11px] font-semibold uppercase tracking-eyebrow text-ink-600">
            {columns.map((c) => (
              <th key={c.key} scope="col" className={`px-3.5 py-2.5 ${c.numeric ? "text-right" : ""} ${c.className ?? ""}`}>{c.header}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr
              key={rowKey(r)}
              onClick={onRowClick ? () => onRowClick(r) : undefined}
              onKeyDown={onRowClick ? (e) => {
                if (e.target !== e.currentTarget) return;
                if (e.key === "Enter") onRowClick(r);
                // Arrow keys move between rows (UX fix list 2026-11-25).
                else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                  const next = (e.key === "ArrowDown" ? e.currentTarget.nextElementSibling : e.currentTarget.previousElementSibling) as HTMLElement | null;
                  if (next) { e.preventDefault(); next.focus(); }
                }
              } : undefined}
              tabIndex={onRowClick ? 0 : undefined}
              // Zebra rows keep long ledgers readable across a wide screen.
              className={`border-b border-ink-200/60 last:border-0 even:bg-ink-50/70 ${onRowClick ? "cursor-pointer transition-colors hover:bg-vanilla-50 focus-visible:bg-brand-50 focus-visible:outline-none" : ""}`}
            >
              {columns.map((c) => (
                <td key={c.key} className={`px-3.5 py-2.5 coarse:py-3.5 align-top ${c.numeric ? "text-right tabular-nums" : ""} ${c.className ?? ""}`}>{c.cell(r)}</td>
              ))}
            </tr>
          ))}
        </tbody>
        {footer && <tfoot className="border-t border-ink-300 bg-ink-50 font-semibold">{footer}</tfoot>}
      </table>
      {rows.length === 0 && (loading ? (
        // Placeholder rows of the real row height: the table does not jump when its rows arrive.
        <div role="status" className="grid gap-px p-2">
          <span className="sr-only">Loading</span>
          {[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-10 w-full rounded-none" />)}
        </div>
      ) : (
        <EmptyState title={empty} hint={typeof emptyHint === "string" ? emptyHint : emptyHint === undefined ? emptyHintFor(label) : undefined} action={typeof emptyHint === "string" || emptyHint === undefined ? undefined : emptyHint} />
      ))}
      {loading && rows.length > 0 && <div className="pointer-events-none absolute right-2 top-2"><Spinner label="Refreshing" /></div>}
    </ScrollRegion>
  );
}

/** Previous / next pager for cursor-paginated lists (see usePaged). */
export function Pager({ page, hasPrev, hasNext, prev, next }: { page: number; hasPrev: boolean; hasNext: boolean; prev: () => void; next: () => void }) {
  if (!hasPrev && !hasNext) return null;
  return (
    <nav aria-label="Pagination" className="mt-2 flex items-center justify-end gap-2 text-sm">
      <Button size="sm" onClick={prev} disabled={!hasPrev} aria-label="Previous page">
        <Icon name="chevronLeft" /> Previous
      </Button>
      <span className="tabular-nums text-ink-500">Page {page}</span>
      <Button size="sm" onClick={next} disabled={!hasNext} aria-label="Next page">
        Next <Icon name="chevronRight" />
      </Button>
    </nav>
  );
}
