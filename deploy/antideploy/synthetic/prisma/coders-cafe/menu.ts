/**
 * SYNTHETIC PLACEHOLDER for the hosted (Antideploy) upload only. The real module holds one
 * restaurant's menu and is not uploaded; the hosted edition never imports it into a database.
 * Same exports and types as the real module; every value is invented.
 */
export type VegBasis = "board" | "name";
export type CafeVariant = { name: string; price: number };
export type CafeItem = {
  name: string;
  price: number;
  sizes?: CafeVariant[];
  isVeg: boolean;
  vegBasis: VegBasis;
  description?: string;
  source: string;
  pizzaAddOns?: boolean;
};
export type CafeCategory = { name: string; sortOrder: number; items: CafeItem[] };

export const CODERS_CAFE_MENU: CafeCategory[] = [
  { name: "Synthetic", sortOrder: 1, items: [{ name: "Synthetic item", price: 100, isVeg: true, vegBasis: "name", source: "synthetic placeholder" }] },
];

export const PIZZA_ADD_ONS = { name: "Synthetic Add-ons", minSelect: 0, maxSelect: 1, options: [{ name: "Synthetic option", priceDelta: 10 }] };

export const UNRESOLVED: Array<{ item: string; reason: string }> = [];

export function menuItemCount(menu: CafeCategory[] = CODERS_CAFE_MENU): number {
  return menu.reduce((n, c) => n + c.items.length, 0);
}
