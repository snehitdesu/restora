/**
 * Restaurant menu import from CSV/JSON
 */
import type { PrismaClient } from "@prisma/client";
import type { AccessContext } from "@/server/db/scope";
import { ConflictError, ForbiddenError, ValidationError } from "@/server/db/scope";
import { assertCan } from "@/server/auth/rbac";
import { D, money } from "@/domain/money";
import { runInTx } from "@/server/services/_workflow";
import { createMenuCategory, updateMenuCategory } from "@/server/services/menu";
import { prisma as db } from "@/server/db/client";

export interface MenuImportItem {
  categoryName: string;
  itemName: string;
  price: number;
  isVeg?: boolean;
  description?: string;
  gstPercent?: number;
}

export interface MenuImportResult {
  valid: MenuImportItem[];
  invalid: Array<{ row: number; item: MenuImportItem; error: string }>;
  duplicates: Array<{ itemName: string; count: number }>;
  summary: { total: number; valid: number; invalid: number };
}

/**
 * Validate menu import data
 */
export function validateMenuImport(items: unknown[]): MenuImportResult {
  const result: MenuImportResult = {
    valid: [],
    invalid: [],
    duplicates: [],
    summary: { total: 0, valid: 0, invalid: 0 },
  };

  const seen = new Map<string, number>();

  for (let i = 0; i < items.length; i++) {
    result.summary.total++;
    const item = items[i] as Record<string, unknown>;

    try {
      // Validate required fields
      const categoryName = String(item.categoryName || "").trim();
      const itemName = String(item.itemName || "").trim();
      const price = Number(item.price);

      if (!categoryName) throw new Error("Category name is required");
      if (!itemName) throw new Error("Item name is required");
      if (!Number.isFinite(price) || price < 0) throw new Error("Price must be a valid positive number");

      const validated: MenuImportItem = {
        categoryName,
        itemName,
        price,
        isVeg: item.isVeg === true || String(item.isVeg || "").toLowerCase() === "true",
        description: item.description ? String(item.description).trim() : undefined,
        gstPercent: item.gstPercent ? Number(item.gstPercent) : 5,
      };

      // Track duplicates
      const key = `${categoryName}:${itemName}`;
      seen.set(key, (seen.get(key) ?? 0) + 1);

      result.valid.push(validated);
      result.summary.valid++;
    } catch (err) {
      result.invalid.push({
        row: i + 2, // CSV row numbers start at 2 (after header)
        item: item as MenuImportItem,
        error: err instanceof Error ? err.message : String(err),
      });
      result.summary.invalid++;
    }
  }

  // Find duplicates
  for (const [key, count] of seen.entries()) {
    if (count > 1) {
      const [categoryName, itemName] = key.split(":");
      result.duplicates.push({ itemName: `${categoryName}/${itemName}`, count });
    }
  }

  return result;
}

/**
 * Import menu items into the database
 * Requires OWNER role, organization-wide menu.manage permission
 */
export async function importMenu(
  ctx: AccessContext,
  outletId: string,
  items: MenuImportItem[]
): Promise<{ categoriesCreated: number; itemsCreated: number }> {
  assertCan(ctx, "menu.manage", outletId);

  // Verify outlet exists and belongs to org
  const outlet = await db.outlet.findFirst({
    where: { id: outletId, organizationId: ctx.organizationId },
  });
  if (!outlet) throw new ValidationError("Outlet not found");

  // Prevent import if menu is not empty
  const existingItems = await db.menuItem.count({
    where: { organizationId: ctx.organizationId },
  });
  if (existingItems > 0) {
    throw new ConflictError("This restaurant already has menu items. Menu import only works with an empty menu.");
  }

  let categoriesCreated = 0;
  let itemsCreated = 0;

  return await runInTx(db, async (tx) => {
    const categories = new Map<string, string>(); // name -> id

    // Group by category
    const byCategory = new Map<string, MenuImportItem[]>();
    for (const item of items) {
      if (!byCategory.has(item.categoryName)) {
        byCategory.set(item.categoryName, []);
      }
      byCategory.get(item.categoryName)!.push(item);
    }

    // Create categories and items
    for (const [categoryName, categoryItems] of byCategory.entries()) {
      // Create category
      const cat = await tx.menuCategory.create({
        data: {
          organizationId: ctx.organizationId,
          name: categoryName,
          sortOrder: Array.from(byCategory.keys()).indexOf(categoryName) * 10,
        },
      });
      categories.set(categoryName, cat.id);
      categoriesCreated++;

      // Create items in this category
      for (const item of categoryItems) {
        await tx.menuItem.create({
          data: {
            organizationId: ctx.organizationId,
            categoryId: cat.id,
            name: item.itemName,
            basePriceCents: money(item.price),
            taxPct: item.gstPercent || 5,
            isVeg: item.isVeg ?? null,
            description: item.description,
          },
        });
        itemsCreated++;
      }
    }

    return { categoriesCreated, itemsCreated };
  });
}

/**
 * Parse CSV menu import file
 * Simple implementation: tab or comma separated, first row is header
 */
export function parseMenuCSV(
  csv: string
): MenuImportItem[] {
  const lines = csv.trim().split("\n");
  if (lines.length < 2) return [];

  // Detect delimiter
  const headerLine = lines[0];
  const delimiter = headerLine.includes("\t") ? "\t" : ",";

  // Parse header
  const headers = headerLine.split(delimiter).map((h) => h.trim().toLowerCase());
  const colMap = {
    category: headers.indexOf("category") >= 0 ? headers.indexOf("category") : headers.findIndex((h) => h.includes("category")),
    item: headers.findIndex((h) => h.includes("item") || h.includes("name")),
    price: headers.findIndex((h) => h.includes("price")),
    veg: headers.findIndex((h) => h.includes("veg")),
    description: headers.findIndex((h) => h.includes("description")),
    gst: headers.findIndex((h) => h.includes("gst")),
  };

  // Parse data rows
  const result: MenuImportItem[] = [];
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;

    const cols = line.split(delimiter).map((c) => c.trim());

    if (colMap.category < 0 || colMap.item < 0 || colMap.price < 0) {
      // Cannot parse without required columns
      continue;
    }

    result.push({
      categoryName: cols[colMap.category] || "",
      itemName: cols[colMap.item] || "",
      price: Number(cols[colMap.price]) || 0,
      isVeg: cols[colMap.veg] ? String(cols[colMap.veg]).toLowerCase() === "true" : undefined,
      description: colMap.description >= 0 ? cols[colMap.description] : undefined,
      gstPercent: colMap.gst >= 0 ? Number(cols[colMap.gst]) : 5,
    });
  }

  return result;
}
