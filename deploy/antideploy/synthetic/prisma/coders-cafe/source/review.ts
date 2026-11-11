/**
 * SYNTHETIC PLACEHOLDER for the hosted (Antideploy) upload only.
 *
 * The real file holds one restaurant's own records (supplier GSTINs and contacts, invoice prices,
 * opening stock) and is never uploaded. On the hosted edition the Coders' Cafe import endpoint does
 * not exist (src/app/api/menu/[[...path]]/route.ts desktopOnly), so nothing reads these values there.
 * Same exports and types as the real module so the server build type-checks; every value is invented.
 */
export const SOURCE_SHA256 = "0000000000000000000000000000000000000000000000000000000000000000";

export const MENU_GST_PCT = 5;

export const PRICE_OVERRIDES: Record<number, { price: number; source: string }> = {};

export type ReviewStatus = "OK" | "X" | "AMBIGUOUS" | "UNMARKED";
export type ChefEdit = { op: "remove"; id: string } | { op: "replace"; id: string; with: string };
export type Review = { status: ReviewStatus; source: string; edits?: ChefEdit[]; note?: string };

export const PREP_REVIEW: Record<string, Review> = {
  synthetic_prep: { status: "UNMARKED", source: "synthetic placeholder" },
};

export const DISH_REVIEW: Record<number, Review> = {
  1: { status: "UNMARKED", source: "synthetic placeholder" },
};

export const EXTRA_INGREDIENTS = [
  { id: "synthetic_extra", name: "Synthetic ingredient", category: "Synthetic", buy_unit: "kg", recipe_unit: "g", source: "synthetic placeholder" },
] as const;

export const PACKAGING = [
  { id: "pk_synthetic_a", name: "Synthetic packaging A", source: "synthetic placeholder" },
  { id: "pk_synthetic_b", name: "Synthetic packaging B", unitPrice: 1, source: "synthetic placeholder" },
] as const;

export const PACKAGING_PER_ITEM = [{ id: "pk_synthetic_a", qty: 1 }] as const;
export const PACKAGING_PER_PIZZA = [{ id: "pk_synthetic_b", qty: 1 }] as const;
export const PIZZA_CATEGORY = "Pizza";
export const ADD_ON_CATEGORIES = ["Synthetic Add-ons"] as const;

export const SUPPLIERS = [
  { key: "synthetic_a", name: "Synthetic Supplier A", companyName: "Synthetic Supplier A", gstin: "00AAAAA0000A0Z0", address: "Synthetic address", category: "Synthetic", source: "synthetic placeholder" },
  { key: "synthetic_b", name: "Synthetic Supplier B", companyName: "Synthetic Supplier B", gstin: "00BBBBB0000B0Z0", category: "Synthetic", source: "synthetic placeholder" },
  { key: "synthetic_c", name: "Synthetic Supplier C", companyName: "Synthetic Supplier C", gstin: "00CCCCC0000C0Z0", phone: "0000000000", email: "supplier@example.invalid", address: "Synthetic address", category: "Synthetic", source: "synthetic placeholder" },
] as const;

export const SUPPLIER_PRICES = [
  { supplier: "synthetic_a", id: "synthetic_extra", perBase: 1, source: "synthetic placeholder" },
] as const;

export const OPEN_QUESTIONS = [
  { topic: "Synthetic", question: "synthetic placeholder", source: "synthetic placeholder" },
] as const;

export const OPENING_STOCK_COUNT_DATE = "2000-01-01";
export const OPENING_STOCK = [
  { id: "synthetic_extra", qty: 1, unit: "kg", sheet: "synthetic placeholder" },
  { id: "synthetic_extra", qty: 1, unit: "kg", sheet: "synthetic placeholder", rate: 1 },
] as const;
