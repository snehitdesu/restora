/**
 * Import reconciliation and reporting
 *
 * Generates comprehensive reports comparing:
 * - Source data (menu, recipes, stock) vs imported counts
 * - Duplicates found and resolved
 * - Validation errors and missing dependencies
 * - Data quality metrics
 */
import { type MenuImportResult } from "@/server/services/menuImport";
import { type RecipeImportResult, type RecipeImportReport } from "@/server/services/recipeImport";
import { type StockImportResult, type StockImportReport } from "@/server/services/stockImport";

/**
 * Comprehensive reconciliation report
 */
export interface ReconciliationReport {
  importDate: Date;
  summary: {
    totalSourceItems: number;
    totalImportedItems: number;
    totalValidationErrors: number;
    totalDuplicatesFound: number;
    successRate: string; // Percentage
  };
  menu: {
    sourceCount: number;
    importedCount: number;
    validationErrors: number;
    duplicatesFound: number;
    categoriesImported: number;
    itemsByCategory: Record<string, number>;
  };
  recipes: {
    sourceCount: number;
    importedCount: number;
    statusDraft: number;
    statusApproved: number;
    validationErrors: number;
    itemsWithMissingIngredients: string[];
  };
  stock: {
    sourceCount: number;
    importedCount: number;
    totalValue: string;
    validationErrors: number;
    itemsWithMissingMaterials: string[];
  };
  metrics: {
    dataQualityScore: string; // 0-100
    completenessScore: string; // 0-100
    recommendations: string[];
  };
}

/**
 * Generate reconciliation report from import results
 */
export function generateReconciliationReport(
  menuResult: MenuImportResult | null,
  recipeResult: RecipeImportReport | null,
  stockResult: StockImportReport | null
): ReconciliationReport {
  const report: ReconciliationReport = {
    importDate: new Date(),
    summary: {
      totalSourceItems: (menuResult?.summary.valid ?? 0) + (recipeResult?.sourceCount ?? 0) + (stockResult?.sourceCount ?? 0),
      totalImportedItems: (menuResult?.summary.valid ?? 0) + (recipeResult?.importedCount ?? 0) + (stockResult?.importedCount ?? 0),
      totalValidationErrors: (menuResult?.summary.invalid ?? 0) + (recipeResult?.validationErrors ?? 0) + (stockResult?.validationErrors ?? 0),
      totalDuplicatesFound: (menuResult?.duplicates.length ?? 0) + (recipeResult?.duplicatesFound ?? 0),
      successRate: "0%",
    },
    menu: {
      sourceCount: menuResult?.summary.valid ?? 0,
      importedCount: menuResult?.summary.valid ?? 0,
      validationErrors: menuResult?.summary.invalid ?? 0,
      duplicatesFound: menuResult?.duplicates.length ?? 0,
      categoriesImported: 0,
      itemsByCategory: {},
    },
    recipes: {
      sourceCount: recipeResult?.sourceCount ?? 0,
      importedCount: recipeResult?.importedCount ?? 0,
      statusDraft: recipeResult?.importedRecipes.filter((r) => r.status === "DRAFT").length ?? 0,
      statusApproved: recipeResult?.importedRecipes.filter((r) => r.status === "APPROVED").length ?? 0,
      validationErrors: recipeResult?.validationErrors ?? 0,
      itemsWithMissingIngredients: recipeResult?.itemsWithMissingIngredients.map((i) => i.itemName) ?? [],
    },
    stock: {
      sourceCount: stockResult?.sourceCount ?? 0,
      importedCount: stockResult?.importedCount ?? 0,
      totalValue: stockResult?.totalValue ?? "0",
      validationErrors: stockResult?.validationErrors ?? 0,
      itemsWithMissingMaterials: stockResult?.itemsWithMissingMaterials ?? [],
    },
    metrics: {
      dataQualityScore: "100",
      completenessScore: "100",
      recommendations: [],
    },
  };

  // Calculate categories from menu result
  if (menuResult?.valid) {
    const categories = new Set<string>();
    const itemsByCategory: Record<string, number> = {};

    menuResult.valid.forEach((item) => {
      if (item.categoryName) {
        categories.add(item.categoryName);
        itemsByCategory[item.categoryName] = (itemsByCategory[item.categoryName] ?? 0) + 1;
      }
    });

    report.menu.categoriesImported = categories.size;
    report.menu.itemsByCategory = itemsByCategory;
  }

  // Calculate success rate
  const totalImported = report.summary.totalImportedItems;
  const totalSource = report.summary.totalSourceItems;
  if (totalSource > 0) {
    const successRate = Math.round((totalImported / totalSource) * 100);
    report.summary.successRate = `${successRate}%`;
  }

  // Calculate data quality score
  if (totalSource > 0) {
    const errors = report.summary.totalValidationErrors;
    const duplicates = report.summary.totalDuplicatesFound;
    const issues = errors + duplicates;
    const quality = Math.max(0, 100 - (issues / totalSource) * 100);
    report.metrics.dataQualityScore = quality.toFixed(1);
  }

  // Calculate completeness score
  if (totalSource > 0) {
    const completeness = totalImported > 0 ? (totalImported / totalSource) * 100 : 0;
    report.metrics.completenessScore = completeness.toFixed(1);
  }

  // Add recommendations
  const recommendations: string[] = [];

  if (report.recipes.statusDraft > 0 && report.recipes.statusApproved === 0) {
    recommendations.push("All imported recipes are in DRAFT status. Review and approve recipes before they can be used in production.");
  }

  if (report.recipes.itemsWithMissingIngredients.length > 0) {
    recommendations.push(
      `${report.recipes.itemsWithMissingIngredients.length} recipes have missing ingredients. ` +
        `Create the missing materials in inventory before finalizing recipes.`
    );
  }

  if (report.stock.itemsWithMissingMaterials.length > 0) {
    recommendations.push(
      `${report.stock.itemsWithMissingMaterials.length} stock items reference materials that don't exist. ` +
        `Create the missing materials in inventory.`
    );
  }

  if (report.summary.totalDuplicatesFound > 0) {
    recommendations.push(
      `${report.summary.totalDuplicatesFound} duplicate items were found and skipped. ` +
        `Review the duplicates and decide which version to keep.`
    );
  }

  if (report.summary.totalValidationErrors > 0) {
    recommendations.push(
      `${report.summary.totalValidationErrors} items failed validation. Review errors and correct source data.`
    );
  }

  if (report.summary.totalImportedItems === 0) {
    recommendations.push("No items were imported. Check source data and validation errors.");
  }

  report.metrics.recommendations = recommendations;

  return report;
}

/**
 * Format reconciliation report as human-readable text
 */
export function formatReconciliationReport(report: ReconciliationReport): string {
  const lines: string[] = [];

  lines.push("=== CODERSCAFE IMPORT RECONCILIATION REPORT ===");
  lines.push(`Generated: ${report.importDate.toISOString()}`);
  lines.push("");

  lines.push("SUMMARY");
  lines.push(`  Total Source Items:       ${report.summary.totalSourceItems}`);
  lines.push(`  Total Imported Items:     ${report.summary.totalImportedItems}`);
  lines.push(`  Success Rate:             ${report.summary.successRate}`);
  lines.push(`  Validation Errors:        ${report.summary.totalValidationErrors}`);
  lines.push(`  Duplicates Found:         ${report.summary.totalDuplicatesFound}`);
  lines.push("");

  lines.push("MENU IMPORT");
  lines.push(`  Source Items:             ${report.menu.sourceCount}`);
  lines.push(`  Imported Items:           ${report.menu.importedCount}`);
  lines.push(`  Categories:               ${report.menu.categoriesImported}`);
  Object.entries(report.menu.itemsByCategory).forEach(([category, count]) => {
    lines.push(`    - ${category}: ${count} items`);
  });
  lines.push(`  Validation Errors:        ${report.menu.validationErrors}`);
  lines.push(`  Duplicates:               ${report.menu.duplicatesFound}`);
  lines.push("");

  lines.push("RECIPE IMPORT");
  lines.push(`  Source Recipes:           ${report.recipes.sourceCount}`);
  lines.push(`  Imported Recipes:         ${report.recipes.importedCount}`);
  lines.push(`  Status: DRAFT             ${report.recipes.statusDraft}`);
  lines.push(`  Status: APPROVED          ${report.recipes.statusApproved}`);
  lines.push(`  Validation Errors:        ${report.recipes.validationErrors}`);
  if (report.recipes.itemsWithMissingIngredients.length > 0) {
    lines.push(`  Missing Ingredients:      ${report.recipes.itemsWithMissingIngredients.length}`);
    report.recipes.itemsWithMissingIngredients.slice(0, 5).forEach((item) => {
      lines.push(`    - ${item}`);
    });
    if (report.recipes.itemsWithMissingIngredients.length > 5) {
      lines.push(`    ... and ${report.recipes.itemsWithMissingIngredients.length - 5} more`);
    }
  }
  lines.push("");

  lines.push("OPENING STOCK IMPORT");
  lines.push(`  Source Stock Items:       ${report.stock.sourceCount}`);
  lines.push(`  Imported Stock Items:     ${report.stock.importedCount}`);
  lines.push(`  Total Value:              ₹${report.stock.totalValue}`);
  lines.push(`  Validation Errors:        ${report.stock.validationErrors}`);
  if (report.stock.itemsWithMissingMaterials.length > 0) {
    lines.push(`  Missing Materials:        ${report.stock.itemsWithMissingMaterials.length}`);
    report.stock.itemsWithMissingMaterials.slice(0, 5).forEach((item) => {
      lines.push(`    - ${item}`);
    });
    if (report.stock.itemsWithMissingMaterials.length > 5) {
      lines.push(`    ... and ${report.stock.itemsWithMissingMaterials.length - 5} more`);
    }
  }
  lines.push("");

  lines.push("DATA QUALITY METRICS");
  lines.push(`  Quality Score:            ${report.metrics.dataQualityScore}/100`);
  lines.push(`  Completeness Score:       ${report.metrics.completenessScore}/100`);
  lines.push("");

  if (report.metrics.recommendations.length > 0) {
    lines.push("RECOMMENDATIONS");
    report.metrics.recommendations.forEach((rec) => {
      lines.push(`  • ${rec}`);
    });
  }

  lines.push("");
  lines.push("=== END RECONCILIATION REPORT ===");

  return lines.join("\n");
}
