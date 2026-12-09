/**
 * Setup / onboarding API (one router for every /api/setup/* endpoint).
 *
 *   GET  /api/setup/status                    what exists + setupCompleted
 *   POST /api/setup/complete                  owner marks setup complete (org.manage, org-wide)
 *   POST /api/setup/menu/validate             { csv }                 format check, no writes
 *   POST /api/setup/menu/import               { csv }                 all-or-nothing, empty menu only
 *   POST /api/setup/recipes/validate          { recipes }             format check, no writes
 *   POST /api/setup/recipes/import            { recipes }             all-or-nothing, DRAFT versions only
 *   POST /api/setup/opening-stock/validate    { items }               format check, no writes
 *   POST /api/setup/opening-stock             { outletId, items }     all-or-nothing ledger import
 *
 * Shared router: session (401), same-origin check, JSON bounds, outletId in
 * the caller's organization (404), error mapping (422 with details, 403, 409),
 * and the standard `{ ok, data }` envelope. Each service enforces its own
 * permission. Staff creation, recipe review and approval deliberately use the
 * existing /api/staff (step-up re-auth) and /api/recipes endpoints.
 */
import { z } from "zod";
import { createRouter } from "@/server/api/router";
import { RATE_POLICIES } from "@/server/api/rateLimit";
import { assertCan } from "@/server/auth/rbac";
import { prisma } from "@/server/db/client";
import { setupStatus, completeSetup } from "@/server/services/setup";
import { importMenu, parseMenuCSV, validateMenuImport, MAX_MENU_ROWS } from "@/server/services/menuImport";
import { importRecipes, validateRecipeImport, MAX_RECIPES_PER_IMPORT } from "@/server/services/recipeImport";
import { importOpeningStock, validateStockImport, MAX_OPENING_STOCK_ROWS } from "@/server/services/stockImport";
import { ValidationError } from "@/server/db/scope";

export const runtime = "nodejs";

const csvBody = z.object({ csv: z.string().min(1, "Menu CSV is required").max(1_000_000) });
const recipesBody = z.object({ recipes: z.array(z.unknown()).max(MAX_RECIPES_PER_IMPORT) });
const stockBody = z.object({ items: z.array(z.unknown()).max(MAX_OPENING_STOCK_ROWS) });

export const { GET, POST } = createRouter([
  { method: "GET", path: "status", access: "signed-in", /* setup progress counts (no records) that decide whether the setup guide is shown */ handler: ({ ctx }) => setupStatus(prisma, ctx) },
  { method: "POST", path: "complete", permission: "org.manage", handler: ({ ctx }) => completeSetup(ctx, prisma) },

  {
    method: "POST", path: "menu/validate", permission: "menu.manage",
    handler: async ({ ctx, body }) => {
      assertCan(ctx, "menu.manage");
      const rows = parseMenuCSV(csvBody.parse(body).csv);
      if (rows.length > MAX_MENU_ROWS) throw new ValidationError(`At most ${MAX_MENU_ROWS} menu rows per import`);
      return validateMenuImport(rows);
    },
  },
  { method: "POST", path: "menu/import", permission: "menu.manage", rateLimit: RATE_POLICIES.importPerUser, handler: ({ ctx, body }) => importMenu(ctx, body, prisma) },

  {
    method: "POST", path: "recipes/validate", permission: "recipe.manage",
    handler: async ({ ctx, body }) => {
      assertCan(ctx, "recipe.manage");
      return validateRecipeImport(recipesBody.parse(body).recipes);
    },
  },
  { method: "POST", path: "recipes/import", permission: "recipe.manage", handler: ({ ctx, body }) => importRecipes(ctx, body, prisma) },

  {
    method: "POST", path: "opening-stock/validate", permission: "inventory.view",
    handler: async ({ ctx, body }) => {
      assertCan(ctx, "inventory.view");
      return validateStockImport(stockBody.parse(body).items);
    },
  },
  { method: "POST", path: "opening-stock", permission: "inventory.adjust", handler: ({ ctx, body }) => importOpeningStock(ctx, body, prisma) },
]);
