import type { MenuItemDTO } from "@/features/pos/types";

/**
 * What a POS tile's 4 px left border shows (Owner spec): green = veg, red = non-veg, blue = beverage.
 *
 * The CATEGORY decides first: a category named like a drink ("Beverages - Cold", "Mocktails", "Coffee" …) is a
 * beverage, and any other category is food, whatever station prepares it (bars also serve desserts: "Ice Cream" in
 * "Desserts" at the BAR station is food). Only an item WITHOUT a category falls back to its station (BAR = drink).
 * Everything else is veg or non-veg from the item's own veg flag. Pure, so it is unit-tested and the same everywhere.
 */
export type ItemKind = "veg" | "nonveg" | "beverage";

const DRINK_CATEGORY = /\b(beverages?|drinks?|mocktails?|cocktails?|coffees?|teas?|chai|shakes?|milkshakes?|juices?|smoothies?|sodas?|coolers?|lassi|frappes?|lemonades?)\b/i;

export function itemKind(item: Pick<MenuItemDTO, "isVeg" | "station" | "category">): ItemKind {
  const drink = item.category?.name ? DRINK_CATEGORY.test(item.category.name) : item.station === "BAR";
  if (drink) return "beverage";
  return item.isVeg ? "veg" : "nonveg";
}

export const ITEM_KIND_LABEL: Record<ItemKind, string> = { veg: "Veg", nonveg: "Non-veg", beverage: "Beverage" };
