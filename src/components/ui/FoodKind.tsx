import type { ItemKind } from "@/features/pos/itemKind";
import { ITEM_KIND_LABEL } from "@/features/pos/itemKind";

const MARK_TONE: Record<ItemKind, string> = { veg: "text-veg", nonveg: "text-nonveg", beverage: "text-beverage" };
const PILL_TONE: Record<ItemKind, string> = {
  veg: "border-veg/30 bg-veg-soft text-veg-text",
  nonveg: "border-nonveg/30 bg-nonveg-soft text-nonveg-text",
  beverage: "border-beverage/30 bg-beverage-soft text-beverage-text",
};

/**
 * The marks Indian menus use, so veg / non-veg is never told by colour alone: a square with a dot (veg), a square
 * with a triangle (non-veg), a cup for drinks. Decorative: always paired with a name or a label.
 */
export function KindMark({ kind, className = "h-4 w-4" }: { kind: ItemKind; className?: string }) {
  return (
    <svg viewBox="0 0 16 16" className={`shrink-0 ${className} ${MARK_TONE[kind]}`} aria-hidden focusable="false" fill="none" stroke="currentColor" strokeWidth={1.6}>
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

/** Mark + word pill ("Veg", "Non-veg", "Beverage"); text / background pairs are contrast-tested in both themes. */
export function KindPill({ kind, className = "" }: { kind: ItemKind; className?: string }) {
  return (
    <span data-kind-pill={kind} className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-xs font-semibold ${PILL_TONE[kind]} ${className}`}>
      <KindMark kind={kind} className="h-3.5 w-3.5" />
      {ITEM_KIND_LABEL[kind]}
    </span>
  );
}
