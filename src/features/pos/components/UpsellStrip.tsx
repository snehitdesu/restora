"use client";

/**
 * "Suggest" strip for whoever is taking an order (audit ME-04): up to three dishes guests at this outlet really pair with
 * what is on the order, or that are worth recommending. The server picks them and gives the reason in words; a tap hands the
 * dish back to the caller, which adds it the same way a tap on the menu would (so sizes and add-ons are still asked for).
 * Quiet by design: while loading, on any error and when there is nothing to say, it renders nothing.
 * Compact (one scrolling row; the reason is the tooltip) so the order lines keep their room, and a till can hide it
 * (remembered on that device; Coders' Cafe, 2026-11-30: the strip was squeezing the cart).
 */
import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/api/client";
import { BACKGROUND_HEADER } from "@/constants/auth";
import { formatMoney } from "@/lib/format";
import { Icon } from "@/components/ui/Icon";

export type UpsellHint = { menuItemId: string; name: string; price: number; reason: "PAIRS_WITH" | "FEATURED" | "POPULAR"; with?: string; text: string };

/** Hidden on this till (browser storage), so each counter decides for itself. */
export const SUGGESTIONS_HIDDEN_KEY = "restora.pos.suggestionsHidden";

function useSuggestionsHidden(): [boolean, (hidden: boolean) => void] {
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    try { setHidden(window.localStorage.getItem(SUGGESTIONS_HIDDEN_KEY) === "1"); } catch { /* storage blocked: shown */ }
  }, []);
  const set = useCallback((h: boolean) => {
    setHidden(h);
    try { if (h) window.localStorage.setItem(SUGGESTIONS_HIDDEN_KEY, "1"); else window.localStorage.removeItem(SUGGESTIONS_HIDDEN_KEY); } catch { /* storage blocked */ }
  }, []);
  return [hidden, set];
}

export function UpsellStrip({ outletId, menuItemIds, onAdd, disabled = false }: { outletId: string; menuItemIds: string[]; onAdd: (hint: UpsellHint) => void; disabled?: boolean }) {
  const [hints, setHints] = useState<UpsellHint[]>([]);
  const [hidden, setHidden] = useSuggestionsHidden();
  const key = [...new Set(menuItemIds)].sort().join(",");
  useEffect(() => {
    if (!key || disabled || hidden) {
      setHints([]);
      return;
    }
    const ctrl = new AbortController();
    const t = setTimeout(() => {
      api<UpsellHint[]>("/api/menu/upsell", { query: { outletId, items: key, limit: 3 }, signal: ctrl.signal, headers: { [BACKGROUND_HEADER]: "1" } })
        .then((h) => { if (!ctrl.signal.aborted) setHints(h); })
        .catch(() => { if (!ctrl.signal.aborted) setHints([]); });
    }, 400);
    return () => { clearTimeout(t); ctrl.abort(); };
  }, [outletId, key, disabled, hidden]);
  if (hidden) {
    return key && !disabled ? (
      <div className="border-t border-ink-200 bg-vanilla-50 px-3 py-1 text-right">
        <button type="button" onClick={() => setHidden(false)} className="text-xs font-medium text-ink-600 underline underline-offset-2 hover:text-ink-900">Show suggestions</button>
      </div>
    ) : null;
  }
  if (!hints.length) return null;
  return (
    <section aria-label="Suggestions" className="border-t border-ink-200 bg-vanilla-50 px-3 py-1.5">
      <div className="mb-1 flex items-center justify-between">
        <p className="flex items-center gap-1 text-[11px] font-semibold uppercase tracking-eyebrow text-ink-600"><Icon name="star" className="h-3 w-3" /> Suggest</p>
        <button type="button" onClick={() => setHidden(true)} className="text-xs font-medium text-ink-600 underline underline-offset-2 hover:text-ink-900">Hide</button>
      </div>
      <ul className="flex gap-2 overflow-x-auto pb-0.5">
        {hints.map((h) => (
          <li key={h.menuItemId} className="shrink-0">
            <button type="button" onClick={() => onAdd(h)} title={h.text}
              className="whitespace-nowrap rounded-full border border-vanilla-300 bg-paper px-3 py-1 text-sm font-medium text-ink-900 shadow-xs hover:bg-vanilla-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500">
              <span className="sr-only">Add </span>{h.name} <span className="tabular-nums text-ink-600">{formatMoney(h.price)}</span>
              <span className="sr-only">. {h.text}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
