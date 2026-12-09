/**
 * Allergens and spice level of a menu item (must-do: allergen notes on kitchen tickets and on the guest menu).
 * The fourteen major allergens of food-labelling practice, trimmed to what an Indian menu meets; stored on the item as
 * a comma-separated list of codes. Pure: no database.
 */
export const ALLERGENS = [
  { code: "gluten", label: "Gluten" },
  { code: "dairy", label: "Dairy" },
  { code: "egg", label: "Egg" },
  { code: "peanuts", label: "Peanuts" },
  { code: "nuts", label: "Tree nuts" },
  { code: "soy", label: "Soy" },
  { code: "sesame", label: "Sesame" },
  { code: "mustard", label: "Mustard" },
  { code: "fish", label: "Fish" },
  { code: "shellfish", label: "Shellfish" },
] as const;

export type AllergenCode = (typeof ALLERGENS)[number]["code"];
export const ALLERGEN_CODES = ALLERGENS.map((a) => a.code) as [AllergenCode, ...AllergenCode[]];

const LABEL: Record<string, string> = Object.fromEntries(ALLERGENS.map((a) => [a.code, a.label]));

/** Known codes from the stored string, in the list's order (unknown or repeated codes are dropped). */
export function parseAllergens(stored: string | null | undefined): AllergenCode[] {
  const set = new Set((stored ?? "").split(",").map((s) => s.trim().toLowerCase()));
  return ALLERGEN_CODES.filter((c) => set.has(c));
}

export const allergenLabels = (codes: readonly string[]): string[] => codes.map((c) => LABEL[c] ?? c);

/** 0 not spicy, 1 mild, 2 medium, 3 hot; null when the owner has not said. */
export const SPICE_LEVELS = ["Not spicy", "Mild", "Medium", "Hot"] as const;
export const spiceLabel = (level: number | null | undefined): string | null => (level === null || level === undefined ? null : SPICE_LEVELS[level] ?? null);
