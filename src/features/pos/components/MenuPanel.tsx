"use client";

import { forwardRef, useMemo, useState } from "react";
import type { MenuItemDTO } from "@/features/pos/types";
import { needsConfiguration } from "@/features/pos/modifiers";
import { formatMoney } from "@/lib/format";
import { Icon } from "@/components/ui/Icon";
import { ITEM_KIND_LABEL, itemKind, type ItemKind } from "@/features/pos/itemKind";

type Props = { items: MenuItemDTO[]; onPick: (item: MenuItemDTO) => void };

/** Owner spec: 4 px left border per tile, green veg, red non-veg, blue beverage. */
const KIND_BORDER: Record<ItemKind, string> = { veg: "border-l-veg", nonveg: "border-l-nonveg", beverage: "border-l-beverage" };

/**
 * The marks Indian menus use, so veg / non-veg is never told by colour alone: a square with a dot (veg), a square
 * with a triangle (non-veg), a cup for drinks.
 */
function KindMark({ kind }: { kind: ItemKind }) {
  const tone = kind === "veg" ? "text-veg" : kind === "nonveg" ? "text-nonveg" : "text-beverage";
  return (
    <svg viewBox="0 0 16 16" className={`h-4 w-4 shrink-0 ${tone}`} aria-hidden focusable="false" fill="none" stroke="currentColor" strokeWidth={1.6}>
      {kind === "beverage" ? (
        <path d="M3 5h8v5a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V5zM11 6.5h1.2a1.8 1.8 0 0 1 0 3.6H11M5 2.5v1.2M8 2v1.7" strokeLinecap="round" strokeLinejoin="round" />
      ) : (
        <>
          <rect x="1.8" y="1.8" width="12.4" height="12.4" rx="1.5" />
          {kind === "veg" ? <circle cx="8" cy="8" r="3" fill="currentColor" stroke="none" /> : <path d="M8 4.6l3.4 5.9H4.6z" fill="currentColor" stroke="none" />}
        </>
      )}
    </svg>
  );
}

/** Vertical category rail + search + item grid. Sold-out / not-offered items are visible but not selectable. */
export const MenuPanel = forwardRef<HTMLInputElement, Props>(function MenuPanel({ items, onPick }, searchRef) {
  const [category, setCategory] = useState<string>("all");
  const [query, setQuery] = useState("");

  const categories = useMemo(() => {
    const map = new Map<string, { id: string; name: string; sortOrder: number }>();
    for (const i of items) if (i.category) map.set(i.category.id, i.category);
    return [...map.values()].sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
  }, [items]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((i) => (category === "all" || i.categoryId === category) && (!q || i.name.toLowerCase().includes(q)));
  }, [items, category, query]);

  const available = (i: MenuItemDTO) => i.offered && !i.effectiveSoldOut;

  const tabs = [{ id: "all", name: "All" }, ...categories];
  /** Vertical tab list: Up / Down move between categories (Home / End jump), as screen-reader users expect. */
  function onRailKey(e: React.KeyboardEvent<HTMLDivElement>) {
    const i = tabs.findIndex((t) => t.id === category);
    const next = e.key === "ArrowDown" ? i + 1 : e.key === "ArrowUp" ? i - 1 : e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : null;
    if (next === null) return;
    e.preventDefault();
    const t = tabs[(next + tabs.length) % tabs.length];
    setCategory(t.id);
    requestAnimationFrame(() => document.getElementById(`pos-cat-${t.id}`)?.focus());
  }

  return (
    <section aria-label="Menu" className="flex min-h-0 flex-1">
      {/* Owner spec: categories in a fixed vertical rail on the left. */}
      <div
        role="tablist"
        aria-label="Categories"
        aria-orientation="vertical"
        onKeyDown={onRailKey}
        className="flex w-28 shrink-0 flex-col gap-1 overflow-y-auto border-r border-ink-200 bg-paper p-2 sm:w-40 lg:w-44"
      >
        {tabs.map((c) => {
          const selected = category === c.id;
          return (
            <button
              key={c.id}
              id={`pos-cat-${c.id}`}
              role="tab"
              type="button"
              aria-selected={selected}
              tabIndex={selected ? 0 : -1}
              onClick={() => setCategory(c.id)}
              className={`relative min-h-11 w-full shrink-0 rounded-lg px-3 py-2 text-left text-sm font-semibold leading-snug transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 ${
                selected ? "bg-action-brand text-white shadow-card" : "text-ink-700 hover:bg-ink-100"
              }`}
            >
              {c.name}
            </button>
          );
        })}
      </div>

      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-2 border-b border-ink-200 bg-paper p-2">
          <label className="relative flex-1">
            <span className="sr-only">Search menu</span>
            <Icon name="search" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-500" />
            <input
              ref={searchRef}
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  const first = visible.find(available);
                  if (first) {
                    onPick(first);
                    setQuery("");
                  }
                }
              }}
              placeholder="Search menu  ( / or F1 )"
              className="h-11 w-full rounded-lg border border-ink-200 bg-ink-100 pl-9 pr-3 text-sm text-ink-900 placeholder:text-ink-500 focus:bg-paper focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500"
            />
          </label>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-3">
          {visible.length === 0 ? (
            <p className="p-6 text-center text-sm text-ink-500">{items.length === 0 ? "No menu items are offered at this outlet." : "No items match."}</p>
          ) : (
            <ul className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5">
              {visible.map((item) => {
                const ok = available(item);
                const kind = itemKind(item);
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      disabled={!ok}
                      onClick={() => onPick(item)}
                      aria-label={`${item.name}, ${formatMoney(item.effectivePrice)}${ok ? (needsConfiguration(item) ? ", options" : "") : item.offered ? ", sold out" : ", not offered here"}`}
                      data-kind={kind}
                      title={ITEM_KIND_LABEL[kind]}
                      className={`flex h-28 w-full flex-col justify-between rounded-lg border-l-4 bg-paper p-3 text-left shadow-card transition-[box-shadow,background-color] hover:bg-brand-50 hover:shadow-raised focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 active:translate-y-px disabled:cursor-not-allowed disabled:opacity-55 disabled:hover:bg-paper disabled:hover:shadow-card ${KIND_BORDER[kind]}`}
                    >
                      <span className="flex items-start gap-2">
                        <KindMark kind={kind} />
                        <span className="line-clamp-2 text-sm font-semibold leading-snug text-ink-900">{item.name}</span>
                      </span>
                      <span className="flex items-end justify-between gap-2">
                        <span className="min-w-0 truncate text-xs">
                          {!ok ? <span className="font-semibold text-bad-700">{item.offered ? "Sold out" : "Not offered"}</span> : needsConfiguration(item) ? <span className="text-ink-500">Options</span> : null}
                        </span>
                        {/* Owner spec: bold price, bottom-right. */}
                        <span className="shrink-0 whitespace-nowrap text-base font-extrabold text-ink-900">{formatMoney(item.effectivePrice)}</span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
});
