/**
 * Menu import (setup / onboarding) from CSV.
 *
 * - `parseMenuCSV`: header-driven CSV (comma or tab), RFC 4180 quoting. When
 *   the LAST column is `description`, extra unquoted commas in a row are kept
 *   as part of the description (how the CodersCafe source sheet is written)
 *   instead of being silently cut off.
 * - `validateMenuImport`: format + duplicate check, no database access.
 *   Duplicates are by item name, case-insensitive, because MenuItem names are
 *   unique per organization regardless of category.
 * - `importMenu`: all-or-nothing. Creates categories and items through the
 *   existing menu services (createMenuCategory / createMenuItem: validation,
 *   uniqueness, audit) inside ONE transaction. Policy: import only into an
 *   organization with NO menu items yet; a retry after success is refused
 *   (409) rather than duplicating anything, and the per-organization unique
 *   item name makes a concurrent second import fail and roll back.
 */
import { z } from "zod";
import type { AccessContext } from "@/server/db/scope";
import { ConflictError, ForbiddenError, ValidationError } from "@/server/db/scope";
import { assertCan } from "@/server/auth/rbac";
import { prisma } from "@/server/db/client";
import { runInTx, type Client } from "@/server/services/_workflow";
import { createMenuCategory, createMenuItem } from "@/server/services/menu";

export interface MenuImportItem {
  categoryName: string;
  itemName: string;
  price: number;
  isVeg: boolean;
  description?: string;
  gstPercent: number;
}

/** Raw parsed row: strings as found in the file (validation converts them). */
export type MenuCsvRow = { categoryName?: string; itemName?: string; price?: string; isVeg?: string; description?: string; gstPercent?: string; row: number; overflow?: boolean };

export interface MenuImportResult {
  valid: MenuImportItem[];
  invalid: Array<{ row: number; itemName: string; error: string }>;
  duplicates: Array<{ itemName: string; count: number; rows: number[] }>;
  summary: { total: number; valid: number; invalid: number };
}

export const MAX_MENU_ROWS = 1000;
const DEFAULT_GST = 5;

/** Split CSV text into records (RFC 4180: quoted fields, "" escapes, newlines inside quotes). */
function csvRecords(text: string, delimiter: string): string[][] {
  const records: string[][] = [];
  let field = "", record: string[] = [], quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"' && field.trim() === "") { quoted = true; field = ""; }
    else if (c === delimiter) { record.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      record.push(field); field = "";
      records.push(record); record = [];
    } else field += c;
  }
  if (field !== "" || record.length) { record.push(field); records.push(record); }
  return records.filter((r) => r.some((f) => f.trim() !== ""));
}

const HEADER_ALIASES: Record<keyof Omit<MenuCsvRow, "row" | "overflow">, string[]> = {
  categoryName: ["category", "categoryname"],
  itemName: ["item", "itemname", "name", "dish", "dishname"],
  price: ["price", "rate", "mrp"],
  isVeg: ["isveg", "veg", "vegnonveg"],
  description: ["description", "desc"],
  gstPercent: ["gst", "gstpercent", "gstpct", "taxpct", "tax"],
};

/**
 * Parse a menu CSV with a header row. Returns raw rows (row = 1-based line of
 * the record in the file, header = 1). Throws ValidationError when a required
 * column (category, item, price, isVeg) is missing from the header.
 */
export function parseMenuCSV(csv: string): MenuCsvRow[] {
  const text = (csv ?? "").replace(/^﻿/, "");
  if (!text.trim()) return [];
  const firstLine = text.split(/\r?\n/, 1)[0];
  const delimiter = firstLine.includes("\t") ? "\t" : ",";
  const [header, ...rows] = csvRecords(text, delimiter);
  const norm = header.map((h) => h.trim().toLowerCase().replace(/[^a-z0-9]/g, ""));
  const col = Object.fromEntries(
    Object.entries(HEADER_ALIASES).map(([k, aliases]) => [k, norm.findIndex((h) => aliases.includes(h))])
  ) as Record<keyof typeof HEADER_ALIASES, number>;
  const missing = (["categoryName", "itemName", "price", "isVeg"] as const).filter((k) => col[k] < 0);
  if (missing.length) throw new ValidationError(`Menu CSV header is missing column(s): ${missing.join(", ")} (expected: category, itemName, price, isVeg[, description, gst])`);
  const descriptionLast = col.description === header.length - 1;

  return rows.map((cells, i) => {
    const get = (k: keyof typeof HEADER_ALIASES) => (col[k] >= 0 && col[k] < cells.length ? cells[col[k]].trim() : undefined);
    const overflow = cells.length > header.length;
    const description = descriptionLast && overflow ? cells.slice(col.description).join(delimiter).trim() : get("description");
    return {
      row: i + 2, categoryName: get("categoryName"), itemName: get("itemName"), price: get("price"), isVeg: get("isVeg"), gstPercent: get("gstPercent"),
      description: description || undefined,
      ...(overflow && !descriptionLast ? { overflow: true } : {}),
    };
  });
}

const VEG = new Map<string, boolean>([["true", true], ["yes", true], ["y", true], ["veg", true], ["v", true], ["1", true], ["false", false], ["no", false], ["n", false], ["nonveg", false], ["non-veg", false], ["nv", false], ["0", false]]);

/** Format and duplicate validation (no database access). Accepts parsed CSV rows or plain objects. */
export function validateMenuImport(items: unknown[]): MenuImportResult {
  const result: MenuImportResult = { valid: [], invalid: [], duplicates: [], summary: { total: items.length, valid: 0, invalid: 0 } };
  const byName = new Map<string, { name: string; rows: number[] }>();
  const candidates: Array<{ row: number; item: MenuImportItem }> = [];

  items.forEach((raw, i) => {
    const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const row = typeof r.row === "number" ? r.row : i + 1;
    const str = (v: unknown) => (v === undefined || v === null ? "" : String(v).trim());
    const errors: string[] = [];
    const categoryName = str(r.categoryName);
    const itemName = str(r.itemName);
    const priceText = str(r.price);
    const price = typeof r.price === "number" ? r.price : priceText === "" ? NaN : Number(priceText.replace(/^₹\s*/, ""));
    const vegText = str(r.isVeg).toLowerCase();
    const isVeg = typeof r.isVeg === "boolean" ? r.isVeg : VEG.get(vegText);
    const gstText = str(r.gstPercent);
    const gst = typeof r.gstPercent === "number" ? r.gstPercent : gstText === "" ? DEFAULT_GST : Number(gstText.replace(/%$/, ""));
    const description = str(r.description);

    if (r.overflow) errors.push("row has more columns than the header (quote fields that contain commas)");
    if (!categoryName) errors.push("category is required");
    else if (categoryName.length > 80) errors.push("category is too long (max 80)");
    if (!itemName) errors.push("item name is required");
    else if (itemName.length > 120) errors.push("item name is too long (max 120)");
    if (!Number.isFinite(price) || price <= 0) errors.push("price must be a positive number");
    else if (price > 1_000_000 || Number(price.toFixed(2)) !== price) errors.push("price must have at most 2 decimals and be at most 1,000,000");
    if (isVeg === undefined) errors.push("isVeg must be true/false (or veg/non-veg)");
    if (!Number.isFinite(gst) || gst < 0 || gst > 28) errors.push("gst must be between 0 and 28");
    if (description.length > 1000) errors.push("description is too long (max 1000)");

    if (errors.length) {
      result.invalid.push({ row, itemName: itemName || `Row ${row}`, error: errors.join("; ") });
      return;
    }
    const key = itemName.toLowerCase();
    const seen = byName.get(key) ?? { name: itemName, rows: [] };
    seen.rows.push(row);
    byName.set(key, seen);
    candidates.push({ row, item: { categoryName, itemName, price, isVeg: isVeg!, gstPercent: gst, ...(description ? { description } : {}) } });
  });

  for (const { name, rows } of byName.values()) if (rows.length > 1) result.duplicates.push({ itemName: name, count: rows.length, rows });
  const dupRows = new Set(result.duplicates.flatMap((d) => d.rows));
  for (const c of candidates) {
    if (dupRows.has(c.row)) result.invalid.push({ row: c.row, itemName: c.item.itemName, error: "duplicate item name (item names must be unique across the whole menu)" });
    else result.valid.push(c.item);
  }
  result.invalid.sort((a, b) => a.row - b.row);
  result.summary.valid = result.valid.length;
  result.summary.invalid = result.invalid.length;
  return result;
}

const importInput = z.object({ csv: z.string().min(1, "Menu CSV is required").max(1_000_000) });

/**
 * Validate and import a menu CSV, all-or-nothing. Needs org-wide menu.manage
 * (the menu is organization-wide). Any invalid or duplicate row rejects the
 * whole import (422, details.invalid); a non-empty menu is a 409.
 */
export async function importMenu(ctx: AccessContext, input: unknown, db: Client = prisma): Promise<{ categoriesCreated: number; categoriesReused: number; itemsCreated: number }> {
  assertCan(ctx, "menu.manage");
  if (!ctx.isSuperAdmin && !ctx.isOrgWide) throw new ForbiddenError("The menu is organization-wide; importing it needs an org-wide role with menu.manage");
  const { csv } = importInput.parse(input);
  const rows = parseMenuCSV(csv);
  if (rows.length === 0) throw new ValidationError("The menu CSV has no item rows");
  if (rows.length > MAX_MENU_ROWS) throw new ValidationError(`At most ${MAX_MENU_ROWS} menu rows per import`);
  const validation = validateMenuImport(rows);
  if (validation.invalid.length) {
    throw new ValidationError(`Menu import rejected: ${validation.invalid.length} invalid or duplicate row(s); nothing was imported`, { invalid: validation.invalid, duplicates: validation.duplicates });
  }

  return runInTx(db, async (tx) => {
    // Inside the transaction, so two concurrent imports cannot both see an empty menu and both commit.
    if ((await tx.menuItem.count({ where: { organizationId: ctx.organizationId } })) > 0) {
      throw new ConflictError("This restaurant already has menu items; the setup import only fills an empty menu. Edit the menu instead.");
    }
    const existing = await tx.menuCategory.findMany({ where: { organizationId: ctx.organizationId }, select: { id: true, name: true } });
    const categoryIds = new Map(existing.map((c) => [c.name.toLowerCase(), c.id]));
    let categoriesCreated = 0, categoriesReused = 0, sortOrder = 0;
    const counted = new Set<string>();
    for (const item of validation.valid) {
      const key = item.categoryName.toLowerCase();
      if (!categoryIds.has(key)) {
        const cat = await createMenuCategory(ctx, { name: item.categoryName, sortOrder: (sortOrder += 10) }, tx);
        categoryIds.set(key, cat.id);
        categoriesCreated++;
        counted.add(key);
      } else if (!counted.has(key)) {
        categoriesReused++;
        counted.add(key);
      }
      await createMenuItem(ctx, { name: item.itemName, categoryId: categoryIds.get(key), price: item.price, taxPct: item.gstPercent, isVeg: item.isVeg, description: item.description }, tx);
    }
    return { categoriesCreated, categoriesReused, itemsCreated: validation.valid.length };
  });
}
